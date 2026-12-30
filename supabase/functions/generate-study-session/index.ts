import { handleStudyRequest } from "./study.ts";

Deno.serve((request) => handleStudyRequest(request, Deno.env, fetch));
