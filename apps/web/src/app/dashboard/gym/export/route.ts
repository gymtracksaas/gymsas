import { answerGymExport } from "./export-request.ts";

export function POST(request: Request) {
  return answerGymExport(request);
}
