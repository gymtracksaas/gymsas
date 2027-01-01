import { answerReportFile } from "./file-request.ts";

export function POST(request: Request) {
  return answerReportFile(request);
}
