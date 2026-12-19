import db from "../db.server";

// Liveness check for Docker and uptime monitoring. Not linked from the app UI.
export const loader = async () => {
  try {
    await db.$queryRaw`SELECT 1`;
    return Response.json({ ok: true });
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }
};
