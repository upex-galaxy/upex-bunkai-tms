import type { NextRequest } from 'next/server';
import { getAuth, jsonResponse, withApiHandler } from '@lib/api/handler';
import { handleBugArchiveAction } from '../../archive-state';

export const POST = withApiHandler(async (request: NextRequest, ctx) => {
  return jsonResponse(await handleBugArchiveAction(request, getAuth(ctx), 'archive'), { status: 200 });
}, { auth: 'required', requires: ['atc:write'] });
