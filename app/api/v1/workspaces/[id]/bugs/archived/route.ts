import type { NextRequest } from 'next/server';
import { getAuth, jsonResponse, withApiHandler } from '@lib/api/handler';
import { readWorkspaceBugsPage } from '../read-page';

export const GET = withApiHandler(async (request: NextRequest, ctx) => {
  return jsonResponse(await readWorkspaceBugsPage(request, getAuth(ctx).db, { archivedOnly: true }), { status: 200 });
}, { auth: 'required', requires: ['atc:read'] });
