import { admin, asUser, bearer, corsHeaders } from '../_shared/common.ts';
import { documents } from './handler.ts';

Deno.serve(req => documents(req, admin, asUser, bearer(req), corsHeaders(req)));
