"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { signIn } from "./actions";

export function LoginForm() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    // Del lado del servidor (ver ./actions.ts): anda aunque la red del
    // navegador no llegue a Supabase.
    let res;
    try {
      res = await signIn(email, password);
    } catch {
      res = { ok: false as const, error: "No se pudo conectar. Revisá la conexión y probá de nuevo." };
    }
    setLoading(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    router.replace("/admin");
    router.refresh();
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <label className="block text-sm panel-label mb-1" htmlFor="email">
          Email
        </label>
        <input
          id="email"
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="w-full rounded-md panel-input px-3 py-2 text-sm"
        />
      </div>
      <div>
        <label className="block text-sm panel-label mb-1" htmlFor="password">
          Contraseña
        </label>
        <input
          id="password"
          type="password"
          required
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="w-full rounded-md panel-input px-3 py-2 text-sm"
        />
      </div>
      {error && <p className="text-sm text-red-500 panel-enter">{error}</p>}
      <button
        type="submit"
        disabled={loading}
        className="w-full rounded-md panel-button-primary font-medium py-2 transition-colors disabled:opacity-50"
      >
        {loading ? "Entrando..." : "Entrar"}
      </button>
    </form>
  );
}
