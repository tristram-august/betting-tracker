/* Helpers for Netlify Identity (optional) */
/* Add this to index.html <head> (or via script tag):
<script src="https://identity.netlify.com/v1/netlify-identity-widget.js"></script>
*/

export function identity(): any | null {
  return (window as any).netlifyIdentity || null;
}

export function currentUser() {
  const id = identity();
  return id?.currentUser() || null;
}

export async function authHeader(): Promise<Record<string, string>> {
  const id = identity();
  const user = id?.currentUser?.();
  if (!user) return {};
  const token = await user.jwt();
  return { Authorization: `Bearer ${token}` };
}
