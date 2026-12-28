import type { ReactNode } from 'react';
import { Icon, ICON_NAMES } from '../ui/icons';
import type { Entry, Preview, SavedPreview } from './changes';
import { tr } from './locale';
import { statusText } from './changes';

function Rows({ title, entries, open }: { title: string; entries: Entry[]; open?: boolean }) {
  if (!entries.length) return null;
  return <details open={open}>
    <summary><Icon name="chevronRight" size={14}/>{title}<span>{entries.length}</span></summary>
    <ul className={open ? 'ai-review' : undefined}>
      {entries.map(({ icon, change, name, detail, value, color },i) => {
        const action = change === 'added' ? tr('Добавить','Add') : change === 'removed' ? tr('Удалить','Remove')
          : change === 'changed' ? tr('Изменить','Change') : '';
        const tip = [[action,name].filter(Boolean).join(' · '), detail].filter(Boolean).join('\n');
        return <li key={i} className={change} data-tip={tip} aria-label={tip} tabIndex={0}>
          {color ? <span className="color-swatch" style={{ backgroundColor:color }}/> :
            <Icon name={icon && ICON_NAMES.includes(icon) ? icon : 'edit'} size={16}/>}
          <span className="ai-entry-name">{name}</span>
          {value && <span className="ai-size">{value}</span>}
          {change && <span className="ai-change" aria-label={action}>
            {change === 'changed' ? <Icon name="edit" size={12}/> : change === 'added' ? '+' : '−'}
          </span>}
          {open && detail && <span className="ai-extra">{detail}</span>}
        </li>;
      })}
    </ul>
  </details>;
}


export function PreviewCard({ preview, children, caption }: {
  preview: Preview & { status?: SavedPreview['status'] }; children?: ReactNode; caption?: string;
}) {
  const { image, operations, parts, status, notice } = preview;
  const review = !status && (notice || operations.some(e => e.change === 'removed'));
  return <section className={'ai-card ' + (status || 'ai-proposal')}>
    <div className="ai-card-title">
      {status === 'applied' && <Icon name="check" size={16}/>}
      <strong>{statusText(status)}</strong>
    </div>
    {notice && <div className="ai-notice">{notice}</div>}
    {image && <img src={image} width={600} height={320} loading={status ? 'lazy' : 'eager'}
      alt={tr('Предпросмотр модели','Model preview')}/>}
    <Rows title={tr('Операции','Operations')} entries={operations} open={!!review}/>
    <Rows title={tr('Детали','Parts')} entries={parts}/>
    {caption && <small>{caption}</small>}
    {children && <div className="ai-decisions">{children}</div>}
  </section>;
}
