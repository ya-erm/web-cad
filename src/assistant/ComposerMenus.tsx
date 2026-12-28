import { useEffect, useRef, useState } from 'react';
import type { Feature } from '../core/types';
import { FEATURE_LABELS } from '../core/features';
import { t, tName } from '../i18n';
import { featureIcon } from '../ui/FeatureDialog';
import { Icon } from '../ui/icons';
import { tr } from './locale';

interface Props {
  features: Feature[];
  manual: string;
  choose(id: string): void;
  mode: string;
  setMode(mode: string): void;
  locked: string;
  disabled: boolean;
  focusInput(): void;
}

export function ComposerMenus({ features, manual, choose, mode, setMode, locked, disabled, focusInput }: Props) {
  const [menu, open] = useState<'mode' | 'feature' | null>(null);
  const [query, search] = useState('');
  const [row, highlight] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const modes = [
    { id: 'ask', icon: 'eye', title: tr('Только отвечать','Only answer'),
      description: tr('Ассистент изучит модель и ответит на вопросы. Документ останется без изменений.', 'Inspect the model and answer questions. Leave the document unchanged.') },
    { id: 'edit', icon: 'edit', title: tr('Спросить перед правкой','Ask before editing'),
      description: tr('Сначала покажет результат. Правки попадут в документ, когда вы нажмёте «Применить».', 'Show a preview first. Changes take effect when you click Apply.') },
    { id: 'auto', icon: 'play', title: tr('Применять сразу','Apply immediately'),
      description: tr('Сразу применит проверенные построения. Для удаления, работы с документами и версиями спросит отдельно.', 'Apply checked geometry directly. Deletions, document and version actions still need confirmation.') },
  ] as const;
  const current = modes.find(m => m.id === mode)!;
  const hits = features.filter(f => [f.name, tName(f.name), t(FEATURE_LABELS[f.type] ?? f.type)]
    .some(s => s.toLowerCase().includes(query.trim().toLowerCase())));
  useEffect(() => {
    if (!menu) return;
    const outside = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) open(null); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [menu]);
  useEffect(() => {
    if (menu === 'feature') root.current?.querySelector('.ai-current')?.scrollIntoView({ block: 'nearest' });
    if (menu === 'mode') root.current?.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus();
  }, [row, menu]);
  function close() { open(null); focusInput(); }
  function pick(id: string) { choose(id === manual ? '' : id); close(); }
  return <div className="ai-menus" ref={root} onKeyDown={e => {
    if (e.key === 'Escape' && menu) { e.preventDefault(); close(); }
  }} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) open(null); }}>
    {!!features.length && <button className={'icon-btn ai-mention' + (manual ? ' attached' : '')}
      aria-expanded={menu === 'feature'} disabled={disabled} title={tr('Указать операцию','Choose a feature')}
      onClick={() => { search(''); highlight(0); open(menu === 'feature' ? null : 'feature'); }}>@</button>}
    <button className={'ai-mode' + (mode === 'auto' ? ' ai-immediate' : '')} aria-expanded={menu === 'mode'}
      disabled={disabled} title={locked || current.description} onClick={() => open(menu === 'mode' ? null : 'mode')}>
      <Icon name={locked ? 'lock' : current.icon} size={15}/><span>{current.title}</span><Icon name="chevronDown" size={14}/>
    </button>
    {menu === 'mode' && <div className="ai-menu" role="group" aria-label={tr('Режим правок','Edit mode')}>
      <strong>{tr('Как изменять документ?', 'How should edits work?')}</strong>
      {locked && <p>{locked}</p>}
      {modes.map(m => <button key={m.id} aria-pressed={m.id === mode} disabled={!!locked && m.id !== 'ask'} onClick={() => {
        if (m.id !== 'auto' || mode === 'auto' || confirm(tr('Применять правки без подтверждения в этом чате?', 'Apply edits without asking in this chat?'))) setMode(m.id);
        close();
      }}>
        <Icon name={m.icon} size={17}/>
        <span><b>{m.title}</b><small>{m.description}</small></span>
        {mode === m.id && <Icon name="check" size={17}/>}
      </button>)}
    </div>}
    {menu === 'feature' && <div className="ai-menu">
      <input autoFocus type="search" placeholder={tr('Поиск по имени или типу операции','Search by feature name or type')}
        value={query} onChange={e => { search(e.target.value); highlight(0); }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || !hits.length) return;
          if (e.key === 'Enter' && hits[row]) { e.preventDefault(); pick(hits[row].id); }
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            highlight((row + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length);
          }
        }} />
      {manual && <button onClick={() => pick(manual)}><Icon name="close" size={16}/>{tr('Убрать из контекста','Remove from context')}</button>}
      {!hits.length && <p>{tr('Нет подходящих операций','No matching features')}</p>}
      {hits.map((f,i) => <button key={f.id} className={i === row ? 'ai-current' : ''} aria-pressed={manual === f.id} onClick={() => pick(f.id)}>
        <Icon name={featureIcon(f)} size={16}/><span>{tName(f.name)}</span>{manual === f.id && <Icon name="check" size={17}/>}
      </button>)}
    </div>}
  </div>;
}
