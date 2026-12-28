import { webcadApi } from '../agent/browser';
import { isVersionOp, type AnyOp } from '../agent/versions';
import { download } from '../ui/exporting';
import { useDoc } from '../store/docStore';
import { useCloudSync } from '../cloud/syncState';
import { instructions } from './operations';
import { tr } from './locale';

type Step = Record<string, unknown> & { op: string };
const reads = new Set(['state', 'query', 'measure', 'feature', 'versions', 'animate', 'help']);

function methodOf(step: Step) {
  const name = step.method;
  if (typeof name !== 'string' || !Object.hasOwn(webcadApi, name) || name === 'run')
    throw Error('Use Agent API operations directly, or a documented browser method');
  const method = webcadApi[name as keyof typeof webcadApi];
  const args = step.args ?? [];
  if (typeof method !== 'function' || !Array.isArray(args)) throw Error('Invalid API call');
  return () => Reflect.apply(method, webcadApi, args) as unknown;
}

// Only model queries on the open document can feed data back to Codex automatically.
export async function inspect(input: unknown[], signal: AbortSignal) {
  const steps = instructions(input);
  const results = [];
  for (const step of steps) {
    if (step.op !== 'inspect' || typeof step.method !== 'string' || !reads.has(step.method))
      throw Error('Expected a read-only model query');
    signal.throwIfAborted();
    const result = await methodOf(step)();
    results.push({ step, result });
  }
  return results;
}

// Commands touching the library, versions, files or the live editor cannot
// be simulated by runDocumentOps. Execute them only after explicit review.
export function livePlan(steps: Step[]) {
  const account = useCloudSync.getState().accountId;
  let target = useDoc.getState().doc?.id;
  const commands: { title: string; run(): Promise<string> }[] = [];
  for (let i = 0; i < steps.length;) {
    const step = steps[i].op === 'create' ? { op:'api', method:'create', args:[steps[i].name] } : steps[i];
    if (step.op === 'api') {
      const invoke = methodOf(step);
      commands.push({
        title: String(step.method) + '(' + JSON.stringify(step.args ?? []).slice(1,-1).slice(0,240) + ')',
        async run() {
          const value = await invoke();
          if (step.method === 'open' || step.method === 'create') target = (value as { id: string }).id;
          if (step.method === 'cloudOpen') target = (value as { localId: string }).localId;
          if (value && typeof value === 'object' && 'base64' in value) {
            const file = value as { base64: string; fileName: string; mime: string };
            download(Uint8Array.from(atob(file.base64), c => c.charCodeAt(0)), file.fileName, file.mime);
            return file.fileName;
          }
          if (step.method === 'screenshot' && typeof value === 'string') {
            const [header, body] = value.split(',');
            download(Uint8Array.from(atob(body), c => c.charCodeAt(0)), 'WebCAD.png', header.slice(5).split(';')[0]);
            return 'WebCAD.png';
          }
          return value === true ? '' : JSON.stringify(value ?? null).slice(0,4000);
        },
      });
      i++;
    } else {
      const first = i;
      while (i < steps.length && !['api', 'create'].includes(steps[i].op)) i++;
      const batch = steps.slice(first,i);
      commands.push({
        title: batch.map(s => [s.op, s.name ?? s.document ?? s.feature].filter(Boolean).join(' ')).join(', '),
        async run() {
          const report = await webcadApi.run(batch as AnyOp[]);
          if (!report.ok || report.error) throw Error(report.error || report.failed[0]?.error || 'conflict');
          return '';
        },
      });
    }
  }
  return {
    review: true,
    navigates: steps.some(s => ['workspace','branch','create'].includes(s.op) ||
      (s.op === 'api' && ['create','open','cloudOpen'].includes(String(s.method)))),
    summary: [tr('Команды выполнятся по порядку. Отменить все действия одним шагом нельзя.',
      'Commands run in order. They cannot all be undone in one step.'), ...commands.map(c => c.title)],
    async execute(signal: AbortSignal) {
      const output = [];
      for (const command of commands) {
        signal.throwIfAborted();
        if (!account || useCloudSync.getState().accountId !== account || useDoc.getState().doc?.id !== target)
          throw Error('stale');
        output.push(await command.run());
      }
      return output.filter(Boolean).join('\n');
    },
  };
}

export function needsLiveEditor(steps: Step[]) {
  return steps.some(s => s.op === 'api' || isVersionOp(s) || (s.op === 'derived' && s.document));
}
