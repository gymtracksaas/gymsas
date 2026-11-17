import { tap } from 'node:test/reporters';
import { resolve } from 'node:path';

export default async function* reporter(source) {
  async function* checked() {
    let passed = 0;
    const expected = JSON.parse(process.env.GYMTRACK_FOCUSED_FILES || '[]').map(file => resolve(file));
    const passedFiles = new Set();
    for await (const event of source) {
      if (event.type === 'test:pass' && event.data.details?.type !== 'suite' && !event.data.skip && !event.data.todo && event.data.file && resolve(event.data.name) !== resolve(event.data.file)) { passed++; passedFiles.add(resolve(event.data.file)); }
      yield event;
    }
    const missing = expected.filter(file => !passedFiles.has(file));
    if (passed === 0 || missing.length) {
      console.error(`No test cases passed in selected file(s): ${missing.join(', ') || 'all'}. Empty, skipped or unmatched selections are not verification.`);
      process.exitCode = 1;
    }
  }
  yield* tap(checked());
}
