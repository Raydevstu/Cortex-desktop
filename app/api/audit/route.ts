import { auditChainStatus, auditTail } from '@/core/exec/executor';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Audit trail API (Sprint 2).
 *
 * GET /api/audit?max=100 → hash-chained execution events + chain integrity.
 * The chain check is recomputed on every request: if any historical line was
 * edited, inserted or removed, `chain.brokenAtSeq` says where.
 */

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const maxRaw = Number.parseInt(url.searchParams.get('max') ?? '100', 10);
  const max = Number.isFinite(maxRaw) ? Math.min(Math.max(maxRaw, 1), 500) : 100;
  return Response.json(
    {
      events: auditTail(max),
      chain: auditChainStatus(),
    },
    { headers: { 'cache-control': 'no-store, max-age=0' } },
  );
}
