import { formatNumber, LENGTH_FACTOR } from '../core/expr';
import { FEATURE_LABELS } from '../core/features';
import type { Feature, LengthUnit, PartStudioTab, SelRef } from '../core/types';
import { t, tName } from '../i18n';
import type { BuildResult, PartMesh } from '../kernel/protocol';
import { displayColor } from '../store/rebuild';
import { featureIcon, FEATURE_ICONS } from '../ui/FeatureDialog';
import type { IconName } from '../ui/icons';
import { tr } from './locale';

export type Change = 'added' | 'changed' | 'removed';
export interface Entry {
  name: string;
  detail?: string;
  value?: string;
  icon?: IconName;
  color?: string;
  change?: Change;
}
export interface Preview {
  image?: string;
  drawing?: boolean;
  operations: Entry[];
  parts: Entry[];
  notice?: string;
}
export interface SavedPreview extends Preview {
  status: 'applied' | 'discarded' | 'revised' | 'failed';
  caption?: string;
}

export function statusText(status?: SavedPreview['status']) {
  switch (status) {
    case 'applied': return tr('Применено','Applied');
    case 'discarded': return tr('Отклонено','Discarded');
    case 'revised': return tr('Отправлено на доработку','Revision requested');
    case 'failed': return tr('Не применено','Not applied');
    default: return tr('Предпросмотр','Preview');
  }
}

const unitNames = { mm:'мм', cm:'см', m:'м', in:'дюйм', ft:'фут' };
export function quantity(value: string) {
  const match = /^(-?[\d.e+-]+)\s*(mm|cm|m|in|ft|deg)$/.exec(value);
  if (!match || !Number.isFinite(Number(match[1]))) return value;
  const unit = match[2] as LengthUnit | 'deg';
  return formatNumber(Number(match[1])) + (unit === 'deg' ? '°' : ' ' + tr(unitNames[unit], unit));
}
function axes(label: string, ...values: (string | undefined)[]) {
  const axes = values.map((v,i) => v && 'XYZ'[i] + ' ' + quantity(v)).filter(Boolean);
  return axes.length ? label + ' · ' + axes.join(', ') : '';
}

function describe(feature: Feature, previous: Feature | undefined, names: Map<string,string>) {
  const lines: string[] = [];
  const targets = (refs: (string | SelRef)[]) => [...new Set(refs.flatMap(r => typeof r !== 'string' && 'partId' in r && names.has(r.partId)
    ? [names.get(r.partId)] : []))].join(', ');
  if (previous && previous.name !== feature.name) lines.push(tName(previous.name) + ' → ' + tName(feature.name));
  if (previous && previous.suppressed !== feature.suppressed)
    lines.push(feature.suppressed ? tr('Подавить операцию','Suppress feature') : tr('Восстановить операцию','Unsuppress feature'));
  if (feature.type === 'transform') {
    const p = feature.params;
    lines.push([p.copy ? tr('Копировать','Copy') : tr('Переместить','Move'), targets(p.parts)].filter(Boolean).join(' · '));
    if (p.mode === 'free' || p.mode === 'translateXYZ') {
      lines.push(axes(t('Offset'), p.dx, p.dy, p.dz));
      if ([p.rx,p.ry,p.rz].some(v => v && quantity(v) !== '0°')) lines.push(axes(t('Rotation'), p.rx,p.ry,p.rz));
    } else if (p.mode === 'mates') lines.push(tr('По соединителям','By mate connectors'));
    else if (p.mode === 'scale') lines.push(t('Scale') + ' × ' + p.scale);
    else lines.push(t('Offset') + ' · ' + quantity(p.distance), t('Rotation') + ' · ' + quantity(p.angle));
  } else if (feature.type === 'moveFace') {
    const p = feature.params;
    lines.push(targets(p.faces), p.moveType === 'rotate' ? t('Rotation') + ' · ' + quantity(p.angle)
      : (p.moveType === 'offset' ? tr('Смещение по нормали','Offset along normal') : t('Offset')) + ' · ' + quantity(p.distance));
  } else if (feature.type === 'sketch') {
    lines.push(tr('Элементов','Entities') + ' · ' + feature.params.entities.length);
    if (previous?.type === 'sketch') {
      const before = new Map(previous.params.constraints.map(c => [c.id, c.value]));
      for (const c of feature.params.constraints) {
        const old = before.get(c.id);
        if (old && c.value && old !== c.value) lines.push(quantity(old) + ' → ' + quantity(c.value));
      }
    }
  } else {
    const params = feature.params;
    if ('parts' in params && Array.isArray(params.parts)) lines.push(targets(params.parts));
    for (const [key,label] of Object.entries({depth:'Depth',radius:'Radius',diameter:'Diameter',thickness:'Thickness',
      angle:'Angle',distance:'Distance',offset:'Offset',count:'Count',value:'Value'})) {
      const v = Reflect.get(params, key);
      if (typeof v !== 'string' || !v) continue;
      const old = previous && Reflect.get(previous.params,key);
      lines.push((key === 'count' ? tr('Количество','Count') : t(label)) + ' · ' + (typeof old === 'string' && old !== v ? quantity(old) + ' → ' : '') + quantity(v));
    }
  }
  return lines.filter(Boolean).join('\n') || t(FEATURE_LABELS[feature.type]);
}

function size(p: PartMesh, unit: LengthUnit) {
  const [lo,hi] = p.bbox;
  return hi.map((v,i) => formatNumber((v - lo[i]) / LENGTH_FACTOR[unit])).join(' × ') + ' ' + tr(unitNames[unit], unit);
}

// A fresh kernel build may not yet have the editor's palette and part metadata.
function displayed(studio: PartStudioTab, build: BuildResult) {
  return build.parts.map(p => {
    const meta = studio.parts[p.id];
    return { ...p, name: meta?.name || p.name, hidden: meta?.hidden ?? p.hidden,
      color: displayColor(studio, p, build.partOrder) };
  });
}

// Use final feature and part IDs. A single command may create several features,
// and a copy may be edited again later in the same plan.
export function studioChanges(before: PartStudioTab | undefined, after: PartStudioTab, baseline: BuildResult | undefined,
  build: BuildResult, unit: LengthUnit) {
  const original = before && baseline ? displayed(before,baseline) : [];
  const meshes = displayed(after,build);
  const targets = new Map<Entry, string[]>();
  const changed = new Set<string>();
  const names = new Map([...original,...meshes].map(p => [p.id,tName(p.name)]));
  const old = new Map(before?.features.map(f => [f.id,f]));
  const operations: Entry[] = [];
  function operation(f: Feature, change: Change, prev?: Feature) {
    const entry = { name:tName(f.name), icon:featureIcon(f), change,
      detail:change === 'removed' ? undefined : describe(f,prev,names) };
    operations.push(entry);
    const removed = change === 'removed' || f.suppressed;
    const affected = (removed ? baseline : build)?.affectedParts;
    const ids = new Set(affected?.[f.id]);
    // A profile sketch contributes to the bodies made by features that use it.
    if (f.type === 'sketch') {
      for (const consumer of (removed ? before : after)?.features ?? []) {
        if (!('profiles' in consumer.params) || !consumer.params.profiles.some(r => 'sketchId' in r && r.sketchId === f.id)) continue;
        for (const id of affected?.[consumer.id] ?? []) ids.add(id);
      }
    }
    targets.set(entry,[...ids]);
  }
  for (const f of after.features) {
    const prev = old.get(f.id);
    old.delete(f.id);
    if (prev && JSON.stringify(prev) === JSON.stringify(f)) continue;
    operation(f,prev ? 'changed' : 'added',prev);
  }
  for (const f of old.values()) operation(f,'removed');
  const previous = new Map(original.map(p => [p.id,p]));
  const parts: Entry[] = [];
  for (const p of meshes) {
    const prev = previous.get(p.id);
    previous.delete(p.id);
    if (prev && prev.name === p.name && prev.color === p.color && prev.hidden === p.hidden &&
        JSON.stringify(before?.parts[p.id]) === JSON.stringify(after.parts[p.id]) &&
        prev.positions.length === p.positions.length && prev.indices.length === p.indices.length &&
        prev.positions.every((v,i) => v === p.positions[i])) continue;
    const value = size(p,unit);
    const detail = prev && value !== size(prev,unit) ? size(prev,unit) + ' → ' + value : value;
    const entry: Entry = { name:tName(p.name), color:p.color, value, detail, change:prev ? 'changed' : 'added' };
    parts.push(entry);
    targets.set(entry,[p.id]);
    changed.add(p.id);
  }
  const removed = [...previous.values()];
  for (const p of removed) {
    const entry: Entry = { name:tName(p.name), color:p.color, change:'removed', value:size(p,unit) };
    parts.push(entry);
    targets.set(entry,[p.id]);
  }
  return { operations, parts, meshes, changed, removed, targets };
}

type Step = Record<string,unknown> & { op:string };
export function commandEntry(step: Step): Entry {
  if (step.op === 'deleteTab') {
    const icon = step.type === 'partStudio' || step.type === 'assembly' || step.type === 'drawing' ? step.type : 'trash';
    return { icon, name:tr('Удалить вкладку','Delete tab') + ' · ' + String(step.name ?? step.id ?? ''), change:'removed' };
  }
  const method = step.op === 'api' ? String(step.method) : step.op;
  const labels: Record<string,[IconName,string,string]> = {
    create:['document','Создать документ','Create document'], open:['document','Открыть документ','Open document'],
    studio:['partStudio','Студия деталей','Part Studio'], assembly:['assembly','Сборка','Assembly'], drawing:['drawing','Чертёж','Drawing'],
    note:['note','Примечание','Note'], dimension:['dimension','Размер','Dimension'], view:['drawingView','Вид','View'],
    moveView:['drawingView','Переместить вид','Move view'], deleteView:['trash','Удалить вид','Delete view'],
    section:['drawingSection','Разрез','Section'], detail:['drawingView','Выносной вид','Detail view'], bom:['drawing','Спецификация','Bill of materials'],
    insert:['assembly','Вставить экземпляр','Insert instance'], place:['assembly','Разместить экземпляр','Place instance'],
    mate:['mateConnector','Сопряжение','Mate'], group:['assembly','Группа','Group'], relation:['assembly','Зависимость','Relation'],
    deleteMate:['trash','Удалить сопряжение','Delete mate'], deleteInstance:['trash','Удалить экземпляр','Delete instance'],
    explodedView:['assembly','Разнесённый вид','Exploded view'], deleteExplodedView:['trash','Удалить разнесённый вид','Delete exploded view'],
    part:['partItem','Свойства детали','Part properties'], configure:['gear','Выбор конфигурации','Choose configuration'],
    configuration:['gear','Настроить конфигурацию','Edit configuration'], hide:['eyeOff','Видимость','Visibility'],
    version:['history','Сохранить версию','Save version'], branch:['branch','Создать ветвь','New branch'],
    workspace:['branch','Сменить рабочую область','Switch workspace'], merge:['merge','Объединить ветви','Merge branches'],
    cloudUpload:['cloud','Загрузить в облако','Upload to cloud'], cloudOpen:['cloud','Открыть из облака','Open from cloud'],
    cloudUploadFile:['cloud','Загрузить файл в облако','Upload file'], cloudDownload:['cloud','Скачать из облака','Download from cloud'],
    cloudList:['cloud','Документы в облаке','Cloud documents'], cloudStatus:['cloud','Статус облака','Cloud status'],
    cloudSync:['cloud','Синхронизация','Cloud sync'], cloudCreateFolder:['cloud','Создать папку','Create folder'],
    export:['document','Экспорт','Export'], screenshot:['drawingView','Снимок','Screenshot'], documents:['document','Список документов','Documents'],
    undo:['undo','Отменить действие','Undo'], redo:['redo','Повторить действие','Redo'], cancelEdit:['edit','Отменить редактирование','Cancel edit'],
    set:['edit','Изменить параметры','Edit parameters'], delete:['trash','Удалить операцию','Delete feature'],
    rename:['edit','Переименовать','Rename'], suppress:['edit','Подавление операции','Feature suppression'],
  };
  const feature = method === 'feature' ? String(step.type) : method;
  const [icon,ru,en] = Object.hasOwn(labels,method) ? labels[method] : ['edit',method,method] as const;
  const target = step.name ?? step.instance ?? step.feature ?? step.text ?? step.from ?? step.part ??
    (Array.isArray(step.args) ? step.args[0] : undefined);
  const subject = typeof target === 'string' ? tName(target) : '';
  const isFeature = Object.hasOwn(FEATURE_LABELS,feature);
  const key = feature as Feature['type'];
  const label = isFeature ? t(FEATURE_LABELS[key]) : tr(ru,en);
  const options = Array.isArray(step.args) && step.args.find(arg => arg && typeof arg === 'object');
  const detail = [step.document, step.studio, step.to, Array.isArray(step.at) && step.at.join(' × ') + tr(' мм',' mm'),
    method === 'cloudSync' && typeof options?.enabled === 'boolean' &&
      (options.enabled ? tr('Включить синхронизацию','Enable sync') : tr('Отключить синхронизацию','Disable sync')),
    method === 'cloudUpload' && (options?.asCopy ? tr('Создать копию','Create a copy') : tr('Обновить связанный документ или загрузить новый','Update the linked document or upload a new one')),
    options?.folderId,step.part && step.name && typeof step.part === 'string' && tName(step.part)]
    .filter(s => typeof s === 'string').join(' · ');
  return { icon:isFeature ? FEATURE_ICONS[key] : icon, name:[label,subject].filter(Boolean).join(' · '), detail };
}
