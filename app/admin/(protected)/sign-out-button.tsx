import { signOut } from "@/app/admin/login/actions";

// Cierra la sesión del lado del servidor (ver app/admin/login/actions.ts):
// anda aunque la red del navegador no llegue a Supabase.
export function SignOutButton() {
  return (
    <form action={signOut}>
      <button
        type="submit"
        className="text-sm panel-label hover:opacity-80 hover:text-red-500 active:scale-95 transition"
      >
        Cerrar sesión
      </button>
    </form>
  );
}
