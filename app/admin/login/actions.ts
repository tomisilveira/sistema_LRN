"use server";

import { redirect } from "next/navigation";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { clientIp, isRateLimited, takeRateLimit } from "@/lib/rate-limit";

// Login y logout del panel del lado del servidor (nov 2026). Antes el
// navegador hablaba directo con Supabase Auth; desde la red de la
// provincia eso no anda (su DNS no resuelve el dominio del proyecto en
// supabase.co), así que nadie podía entrar al admin desde ahí. El servidor
// sí llega a Supabase, y las cookies de sesión las escribe acá mismo
// @supabase/ssr (lib/supabase/server.ts), igual que antes las escribía el
// navegador: el resto del panel (proxy.ts, getClaims) no cambia.
//
// De paso, límite de intentos fallidos: 10 cada 15 min por IP y 10 por
// email. Por IP es generoso porque en un evento varios admins pueden
// compartir el wifi; por email frena probar contraseñas contra una cuenta
// desde muchas IPs.
const MAX_FAILS = 10;
const FAIL_WINDOW_MS = 15 * 60 * 1000;

export type SignInResult = { ok: true } | { ok: false; error: string };

export async function signIn(email: string, password: string): Promise<SignInResult> {
  const cleanEmail = String(email ?? "").trim().toLowerCase();
  const pass = String(password ?? "");
  if (!cleanEmail || !pass) return { ok: false, error: "Completá el email y la contraseña." };

  const ip = await clientIp();
  const ipKey = `login-ip:${ip}`;
  const emailKey = `login-email:${cleanEmail}`;
  if (isRateLimited(ipKey, MAX_FAILS, FAIL_WINDOW_MS) || isRateLimited(emailKey, MAX_FAILS, FAIL_WINDOW_MS)) {
    return { ok: false, error: "Demasiados intentos fallidos. Esperá 15 minutos y probá de nuevo." };
  }

  try {
    const supabase = await createServerSupabaseClient();
    const { error } = await supabase.auth.signInWithPassword({ email: cleanEmail, password: pass });
    if (error) {
      // Credenciales malas (400) cuentan para el límite; un error de
      // conexión o de Supabase caído no es culpa de quien intenta entrar.
      if (error.status === 400 || error.code === "invalid_credentials") {
        takeRateLimit(ipKey, Number.MAX_SAFE_INTEGER, FAIL_WINDOW_MS);
        takeRateLimit(emailKey, Number.MAX_SAFE_INTEGER, FAIL_WINDOW_MS);
        return { ok: false, error: "Email o contraseña incorrectos." };
      }
      console.error("signIn: Supabase Auth respondió", error.status, error.code);
      return { ok: false, error: "No se pudo conectar con el servicio de ingreso. Probá de nuevo en un momento." };
    }
    return { ok: true };
  } catch (e) {
    console.error("signIn: error inesperado", e instanceof Error ? e.message : e);
    return { ok: false, error: "No se pudo conectar con el servicio de ingreso. Probá de nuevo en un momento." };
  }
}

export async function signOut() {
  const supabase = await createServerSupabaseClient();
  await supabase.auth.signOut();
  redirect("/login");
}
