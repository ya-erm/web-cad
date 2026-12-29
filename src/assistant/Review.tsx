import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../ui/icons';
import { PreviewCard } from './PreviewCard';
import { review, type ReviewPage, type ReviewTarget, type ReviewTask } from './client';
import { failure, tr } from './locale';
import { jobLabel } from './tasks';

export type { ReviewTarget };
const num=(n:number)=>n.toLocaleString(tr('ru-RU','en-US'));
const seconds=(ms:number)=>num(Math.round(ms/100)/10)+' '+tr('с','s');

function outcome(code:string) {
  const labels:Record<string,string>={
    inspect:tr('Запрос геометрии','Geometry query'), invalid:tr('Проверка не пройдена','Validation failed'),
    answer:tr('Ответ','Answer'), proposal:tr('Предложена правка','Proposed edit'),
    generation:tr('Ошибка вызова модели','Model call failed'), validation:tr('Ошибка проверки','Validation error'),
    geometry_unavailable:tr('Геометрия недоступна','Geometry unavailable'),
    quota:tr('Исчерпан лимит','Quota reached'), revoked:tr('Доступ отозван','Access revoked'),
  };
  return labels[code] ?? jobLabel(code);
}

function Task({task:t}:{task:ReviewTask}) {
  return <details className="ai-trace">
    <summary>
      <b className={'ai-state-'+t.status}>{jobLabel(t.status)}</b>
      {' · '}{seconds(t.duration)} · {tr('Вызовы','Calls')} {num(t.calls)} · {tr('Токены','Tokens')} {num(t.tokens)}
    </summary>
    <div>{t.mode==='edit'?tr('Ответы и правки','Answers and edits'):tr('Только ответы','Answers only')}
      {' · '}{tr('Итерации','Iterations')} {t.iterations}</div>
    {t.error && <div>{outcome(t.error)}</div>}
    {t.trace.map(s=><div key={s.call}>
      {s.call}. {outcome(s.outcome)} · {seconds(s.duration)}
      {s.tokens!=null && ' · '+tr('Токены','Tokens')+' '+num(s.tokens)}
      {s.resumed && ' · '+tr('Сеанс продолжен','Session resumed')}
    </div>)}
    <div>ID · {t.id}</div>
  </details>;
}

type Props={user:string;author:string;target:ReviewTarget;close:()=>void};
export function Review({user,author,target,close}:Props) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [cursor,move]=useState(target);
  const [page,setPage]=useState<ReviewPage>();
  const [error,warn]=useState('');
  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  useEffect(()=>{
    const controller=new AbortController();
    void review(user,cursor,controller.signal).then(data=>{
      if (!controller.signal.aborted) setPage(data);
    }).catch(err=>{
      if (!controller.signal.aborted) warn(err.message==='404'?tr('Чат или задание удалены.','Chat or task deleted.'):failure(err));
    });
    return ()=>controller.abort();
  },[user,cursor]);
  const load=(next:ReviewTarget)=>{
    setPage(undefined);
    warn('');
    move(next);
  };
  const title=tr('Чат','Chat')+' · '+author;
  return createPortal(<dialog ref={dialog} className="ai-inspector" aria-label={title}
    onCancel={e=>{if (e.target===e.currentTarget) {e.preventDefault();close();}}}>
    <header>
      <strong>{title}</strong>
      <button className="btn small" disabled={!page && !error} onClick={()=>load({...cursor})}>
        {error?tr('Повторить','Retry'):tr('Обновить','Refresh')}
      </button>
      <button className="icon-btn danger" aria-label={tr('Закрыть','Close')} onClick={close}><Icon name="close" size={18}/></button>
    </header>
    {error ? <p role="alert">{error}</p> : !page ? <p role="status">{tr('Загружаю чат…','Loading chat…')}</p> :
      <section className="ai-transcript">
        {page.earlier && <button className="btn small" onClick={()=>load({...target,before:page.messages[0].seq})}>
          {tr('Предыдущие сообщения','Earlier messages')}</button>}
        {page.messages.map((m,i)=>{
          const selected=m.task?.id!=null && m.task.id===target.id;
          const correction=m.who==='user' && page.messages[i-1]?.preview?.status==='revised';
          const label=m.who==='assistant'?tr('ИИ-Ассистент','AI Assistant'):m.who==='system'?tr('Результат','Outcome'):
            correction?tr('Уточнение','Revision request'):tr('Запрос','Request');
          return <article key={m.seq} className={'ai-post '+m.who}>
            <div className="ai-byline">
              <b>{label}</b>
              {m.task?.documentName && <span>{m.task.documentName}</span>}
              {m.sentAt && <time>{new Date(m.sentAt).toLocaleString(tr('ru-RU','en-US'))}</time>}
            </div>
            {m.label && <small>{m.label}</small>}
            {(!m.preview || m.who!=='system') && <div className={'ai-post-text'+(selected?' chosen':'')}>{m.text}</div>}
            {m.task && <Task task={m.task}/>}
            {m.preview && <PreviewCard preview={m.preview} caption={m.preview.caption}/>}
          </article>;
        })}
        {page.later && <button className="btn small" onClick={()=>load({...target,after:page.messages.at(-1)!.seq})}>
          {tr('Следующие сообщения','Later messages')}</button>}
      </section>}
  </dialog>,document.body);
}
