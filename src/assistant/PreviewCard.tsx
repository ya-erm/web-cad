import { useRef, useState, type ReactNode } from 'react';
import type { Highlight } from './preview';
import { Icon, ICON_NAMES } from '../ui/icons';
import type { Entry, Preview, SavedPreview } from './changes';
import { tr } from './locale';
import { statusText } from './changes';

function Rows({ title, entries, open, show }: { title: string; entries: Entry[]; open?: boolean; show(entry?: Entry):void }) {
  if (!entries.length) return null;
  return <details open={open}>
    <summary><Icon name="chevronRight" size={14}/>{title}<span>{entries.length}</span></summary>
    <ul className={open ? 'ai-review' : undefined}>
      {entries.map(({ icon, change, name, detail, value, color },i) => {
        const action = change === 'added' ? tr('Добавить','Add') : change === 'removed' ? tr('Удалить','Remove')
          : change === 'changed' ? tr('Изменить','Change') : '';
        const tip = [[action,name].filter(Boolean).join(' · '), detail].filter(Boolean).join('\n');
        return <li key={i} className={change} data-tip={tip} data-tip-delay="600" aria-label={tip} tabIndex={0}
          onPointerEnter={() => show(entries[i])} onPointerLeave={() => show()}
          onFocus={() => show(entries[i])} onBlur={() => show()}>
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


function DrawingImage({ image, archived }: { image: string; archived: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [expanded, setExpanded] = useState(false);
  const label = tr('Предпросмотр чертежа','Drawing preview');
  return <>
    <button className="ai-sheet" aria-label={tr('Увеличить чертёж','Enlarge drawing')}
      onClick={() => { setExpanded(true); dialog.current?.showModal(); }}>
      <img src={image} alt={label} loading={archived ? 'lazy' : 'eager'}/>
    </button>
    <dialog className="ai-sheet-view" ref={dialog} aria-label={label} onClose={() => setExpanded(false)}
      onClick={() => dialog.current?.close()}>
      <button className="icon-btn" aria-label={tr('Закрыть','Close')}><Icon name="close" size={18}/></button>
      {expanded && <img src={image} alt={label}/>}
    </dialog>
  </>;
}

export function PreviewCard({ preview, highlight, children, caption }: {
  highlight?: Highlight;
  preview: Preview & { status?: SavedPreview['status'] }; children?: ReactNode; caption?: string;
}) {
  const { image, operations, parts, status, notice } = preview;
  const overlay = useRef<HTMLCanvasElement>(null);
  function show(entry?: Entry) {
    const ctx = overlay.current?.getContext('2d');
    if (!highlight || !ctx) return;
    ctx.clearRect(0,0,ctx.canvas.width,ctx.canvas.height);
    if (entry) highlight.draw(ctx, highlight.targets.get(entry) ?? []);
  }
  const review = !status && (notice || operations.some(e => e.change === 'removed'));
  return <section className={'ai-card ' + (status || 'ai-proposal')}>
    <div className="ai-card-title">
      {status === 'applied' && <Icon name="check" size={16}/>}
      <strong>{statusText(status)}</strong>
    </div>
    {notice && <div className="ai-notice">{notice}</div>}
    {image && preview.drawing && <DrawingImage image={image} archived={!!status}/>}
    {image && !preview.drawing && <div className="ai-thumbnail">
      <img src={image} width={600} height={320} loading={status ? 'lazy' : 'eager'}
        alt={tr('Предпросмотр модели','Model preview')}/>
      {highlight && <canvas ref={overlay} width={600} height={320} aria-hidden="true"/>}
    </div>}
    <Rows title={tr('Операции','Operations')} entries={operations} open={!!review} show={show}/>
    <Rows title={tr('Детали','Parts')} entries={parts} show={show}/>
    {caption && <small>{caption}</small>}
    {children && <div className="ai-decisions">{children}</div>}
  </section>;
}
