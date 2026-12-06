import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { FullConfig, Reporter, Suite, TestCase, TestResult, TestStep } from '@playwright/test/reporter';

export default class JourneyReporter implements Reporter {
  private steps: unknown[] = [];
  private attachments: unknown[] = [];
  private ids = new Map<TestStep, number>();
  private id(step: TestStep): number {
    if (!this.ids.has(step)) this.ids.set(step, this.ids.size);
    return this.ids.get(step)!;
  }
  onBegin(_config: FullConfig, suite: Suite) {
    const root = resolve(process.env.E2E_ARTIFACT_ROOT || '.');
    mkdirSync(root, { recursive: true });
    writeFileSync(resolve(root, 'inventory.json'), JSON.stringify(suite.allTests().map(test => ({ id: test.id, title: test.titlePath(), file: test.location.file })), null, 2));
  }
  onStepEnd(test: TestCase, result: TestResult, step: TestStep) {
    const parents: string[] = [];
    for (let parent = step.parent; parent; parent = parent.parent) parents.push(parent.title);
    this.steps.push({ id: this.id(step), parentId: step.parent ? this.id(step.parent) : undefined, test: test.titlePath(), retry: result.retry, title: step.title, category: step.category, parents, error: step.error, duration: step.duration });
  }
  onTestEnd(test: TestCase, result: TestResult) {
    const project = test.parent?.project()?.name ?? '';
    for (const attachment of result.attachments) {
      if (!attachment.path || attachment.contentType !== 'image/png') continue;
      this.attachments.push({ test: test.titlePath(), file: test.location.file, project, retry: result.retry, name: attachment.name, contentType: attachment.contentType, path: attachment.path });
    }
  }
  onEnd() {
    const root = resolve(process.env.E2E_ARTIFACT_ROOT || '.');
    mkdirSync(root, { recursive: true });
    writeFileSync(resolve(root, 'steps.json'), JSON.stringify(this.steps, null, 2));
    writeFileSync(resolve(root, 'attachments.json'), JSON.stringify(this.attachments, null, 2));
  }
}
