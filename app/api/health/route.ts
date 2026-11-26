import { NextResponse } from "next/server";
import { lookup } from "node:dns/promises";
import net from "node:net";
import tls from "node:tls";

export const dynamic = "force-dynamic";

// Chequeo de salud para Docker / Kubernetes / el balanceador.
//   GET /api/health          → liveness: el proceso Node responde (siempre
//                              200 si está vivo). Usarlo para reiniciar el
//                              contenedor.
//   GET /api/health?deep=1   → readiness: además verifica que Supabase
//                              (API REST) responda. 503 si no. Usarlo para
//                              sacar la réplica del balanceador, NO para
//                              reiniciarla (si Supabase se cae, reiniciar la
//                              app no arregla nada).
//
// Cuando falla, el deep dice EN QUÉ PASO (nov 2026, servidor nuevo sin
// salida a Supabase): resolver el nombre (DNS), abrir la conexión (TCP 443),
// el certificado (TLS) y la consulta (HTTP). Así devops ve si es su DNS, su
// firewall, un proxy que intercepta HTTPS o Supabase mismo, sin tener que
// entrar al contenedor. No expone datos: solo el host público de Supabase,
// las IPs a las que resuelve, códigos de error y tiempos.

const STEP_TIMEOUT_MS = 5000;

type Step = { ok: boolean; ms: number; detail?: string };

function errorCode(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  const code = (e as NodeJS.ErrnoException).code;
  const cause = (e as Error & { cause?: unknown }).cause;
  const causeCode = cause instanceof Error ? (cause as NodeJS.ErrnoException).code ?? cause.message : undefined;
  return [e.name === "Error" ? undefined : e.name, code, causeCode ?? (code ? undefined : e.message)]
    .filter(Boolean)
    .join(" · ")
    .slice(0, 160);
}

async function timed<T>(fn: () => Promise<T>): Promise<{ ms: number; value?: T; error?: string }> {
  const started = Date.now();
  try {
    const value = await fn();
    return { ms: Date.now() - started, value };
  } catch (e) {
    return { ms: Date.now() - started, error: errorCode(e) };
  }
}

function withTimeout<T>(p: Promise<T>, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${label}: sin respuesta en ${STEP_TIMEOUT_MS} ms`)), STEP_TIMEOUT_MS)),
  ]);
}

function tcpConnect(address: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: address, port: 443 });
    const done = (err?: Error) => {
      socket.destroy();
      if (err) reject(err);
      else resolve();
    };
    socket.setTimeout(STEP_TIMEOUT_MS, () => done(new Error(`TCP ${address}:443 sin respuesta en ${STEP_TIMEOUT_MS} ms (¿firewall?)`)));
    socket.once("connect", () => done());
    socket.once("error", done);
  });
}

function tlsHandshake(host: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host, port: 443, servername: host });
    const done = (err?: Error, issuer?: string) => {
      socket.destroy();
      if (err) reject(err);
      else resolve(issuer ?? "");
    };
    socket.setTimeout(STEP_TIMEOUT_MS, () => done(new Error(`TLS sin respuesta en ${STEP_TIMEOUT_MS} ms`)));
    socket.once("secureConnect", () => {
      const cert = socket.getPeerCertificate();
      // Si el emisor no es una CA pública conocida (ej. el proxy de la red
      // que intercepta HTTPS), se ve acá.
      done(undefined, [cert?.issuer?.O, cert?.issuer?.CN].filter(Boolean).join(" / "));
    });
    socket.once("error", done);
  });
}

export async function GET(request: Request) {
  const deep = new URL(request.url).searchParams.has("deep");
  if (!deep) return NextResponse.json({ status: "ok" }, { headers: { "Cache-Control": "no-store" } });

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    return NextResponse.json({ status: "error", supabase: "sin configurar" }, { status: 503 });
  }

  const host = new URL(url).hostname;
  const steps: Record<string, Step> = {};
  // Hay un proxy configurado en el contenedor (solo si está, no el valor).
  const proxy = Boolean(process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy);

  // 1) HTTP completo, como lo hace la app.
  const http = await timed(async () => {
    const res = await fetch(`${url}/rest/v1/disciplines?select=id&limit=1`, {
      headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}` },
      cache: "no-store",
      signal: AbortSignal.timeout(STEP_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.status;
  });

  if (!http.error) {
    return NextResponse.json(
      { status: "ok", supabase: "ok", ms: http.ms },
      { headers: { "Cache-Control": "no-store" } }
    );
  }
  steps.http = { ok: false, ms: http.ms, detail: http.error };

  // 2) Si falló, ver en qué paso: DNS → TCP → TLS.
  const dns = await timed(() => withTimeout(lookup(host, { all: true }), "DNS"));
  steps.dns = dns.error
    ? { ok: false, ms: dns.ms, detail: dns.error }
    : { ok: true, ms: dns.ms, detail: (dns.value ?? []).map((a) => a.address).join(", ") };

  let failedAt = "dns";
  if (!dns.error && dns.value?.length) {
    const first = dns.value.find((a) => a.family === 4) ?? dns.value[0];
    const tcp = await timed(() => tcpConnect(first.address));
    steps.tcp = tcp.error
      ? { ok: false, ms: tcp.ms, detail: tcp.error }
      : { ok: true, ms: tcp.ms, detail: `${first.address}:443` };
    failedAt = "tcp";
    if (!tcp.error) {
      const handshake = await timed(() => tlsHandshake(host));
      steps.tls = handshake.error
        ? { ok: false, ms: handshake.ms, detail: handshake.error }
        : { ok: true, ms: handshake.ms, detail: `certificado emitido por: ${handshake.value || "?"}` };
      failedAt = handshake.error ? "tls" : "http";
    }
  }

  const hint: Record<string, string> = {
    dns: `El servidor no puede resolver ${host}: revisar el DNS del servidor/contenedor (o que el proyecto de Supabase no esté pausado).`,
    tcp: `Resuelve el nombre pero no puede abrir la conexión al puerto 443: revisar firewall / salida a internet${proxy ? "" : " (o configurar HTTPS_PROXY si la red sale por un proxy)"}.`,
    tls: "Conecta pero falla el certificado: probablemente un proxy que intercepta HTTPS; hay que agregar su CA (NODE_EXTRA_CA_CERTS) o excluir el host.",
    http: "La red anda (DNS, TCP y TLS bien) pero la consulta falla: revisar el estado del proyecto en Supabase o las claves.",
  };

  return NextResponse.json(
    { status: "error", supabase: "sin respuesta", host, proxy, failedAt, hint: hint[failedAt], steps },
    { status: 503, headers: { "Cache-Control": "no-store" } }
  );
}
