import { useEffect, useState } from 'react';
import { directory, grant, type Role } from './client';
import { failure, tr } from './locale';
import { jobLabel } from './tasks';
import { Review, type ReviewTarget } from './Review';
import { AccountButton } from '../ui/AccountButton';
import { useCloudSync } from '../cloud/syncState';
import './assistant.css';

export default function AdminPage() {
  const user = useCloudSync(s=>s.accountId);
  return <main className="ai-dashboard">
    <header className="docs-top">
      <div className="brand">
        <a className="brand" href="#/documents"><span className="brand-logo" aria-hidden="true">◆</span>WebCAD</a>
        <span className="brand-section">{tr('ИИ-Ассистент','AI Assistant')}</span>
      </div>
      <AccountButton />
    </header>
    {user ? <Admin user={user} key={user}/> : <p>{tr('Войдите в аккаунт владельца WebCAD.', 'Sign in as the WebCAD owner.')}</p>}
  </main>;
}

type Directory = Awaited<ReturnType<typeof directory>>;
const date = (n:number)=>new Date(n).toLocaleString(tr('ru-RU','en-US'),{dateStyle:'short',timeStyle:'short'});
const num = (v:number)=>v.toLocaleString(tr('ru-RU','en-US'));

function Activity({data,user}:{data:Directory;user:string}) {
  const [target,open]=useState<ReviewTarget>();
  const [owner, setOwner] = useState('');
  const [query, search] = useState('');
  const {metrics, users} = data;
  const name = (id:string)=>users.find(u=>u.id===id)?.displayName || id;
  const matches = (row:{owner:string})=>!owner || row.owner===owner;
  const chats=(metrics.chats ?? []).filter(matches).filter(c=>
    [c.documentName,name(c.owner)].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const tasks = metrics.recent.filter(matches).filter(t=>
    [t.documentName,t.document,t.workspace,t.id,jobLabel(t.status)].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const totals = metrics.totals.filter(matches);
  const sum = (key:'tasks'|'iterations'|'calls'|'tokens')=>totals.reduce((n,t)=>n+t[key],0);
  const errors:Record<string,string> = {
    generation:tr('Вызов модели','Model call'), validation:tr('Проверка модели','Validation'),
    geometry_unavailable:tr('Сервис геометрии','Geometry service'), quota:tr('Лимит','Quota'),
    revoked:tr('Доступ отозван','Access revoked'),
  };
  return <>
    {target && <Review user={user} target={target} author={name(target.owner)} close={()=>open(undefined)}/>}
    <div className="ai-filter">
      <select aria-label={tr('Пользователь','User')} value={owner} onChange={e=>setOwner(e.target.value)}>
        <option value="">{tr('Все пользователи','All users')}</option>
        {users.map(u=><option key={u.id} value={u.id}>{u.displayName}</option>)}
      </select>
      <input type="search" value={query} placeholder={tr('Документ, статус или ID задания','Document, status or task ID')} onChange={e=>search(e.target.value)}/>
    </div>
    <dl>
      {[
        [tr('Сообщения','Messages'),metrics.messages.filter(matches).reduce((n,m)=>n+m.messages,0)],
        [tr('Задания','Tasks'),sum('tasks')],[tr('Итерации','Iterations'),sum('iterations')],
        [tr('Вызовы модели','Model calls'),sum('calls')],[tr('Токены','Tokens'),sum('tokens')],
      ].map(([label,value])=><div key={label}><dt>{label}</dt><dd>{num(Number(value))}</dd></div>)}
    </dl>
    <h3>{tr('Последние задания','Recent tasks')}</h3>
    <div className="ai-table"><table>
      <thead><tr>{[tr('Начало','Started'),tr('Пользователь','User'),tr('Документ','Document'),tr('Статус','Status'),
        tr('Итерации','Iterations'),tr('Вызовы','Calls'),tr('Токены','Tokens'),tr('Время','Duration')].map(h=><th key={h}>{h}</th>)}</tr></thead>
      <tbody>{tasks.map(t=><tr className="ai-open-row" key={t.owner+t.id} onClick={()=>open({owner:t.owner,id:t.id})}>
        <td title={t.id}><button type="button" aria-label={tr('Открыть задание','Open task')+' '+date(t.created)}>{date(t.created)}</button></td><td title={t.owner}>{name(t.owner)}</td>
        <td title={t.document+' · '+t.workspace}>{t.documentName}</td>
        <td className={'ai-state-'+t.status}>{jobLabel(t.status)}{t.error && errors[t.error] && <small>{errors[t.error]}</small>}</td>
        <td>{t.iterations}</td><td>{t.calls}</td><td>{num(t.tokens)}</td><td>{num(Math.round(t.duration/100)/10)} {tr('с','s')}</td>
      </tr>)}</tbody>
    </table></div>
    {!tasks.length && <p>{tr('Нет заданий','No tasks')}</p>}
    <p>{tr('В таблице до 200 последних заданий. Время включает проверку геометрии. Сообщения учитываются и в старых диалогах.',
      'Up to 200 recent tasks. Duration includes geometry checks. Message totals include earlier chats.')}</p>
    <details><summary>{tr('Чаты','Chats')} · {chats.length}</summary>
      <table><thead><tr><th>{tr('Чат','Chat')}</th><th>{tr('Пользователь','User')}</th>
        <th>{tr('Последний документ','Last document')}</th><th>{tr('Сообщения','Messages')}</th>
        <th>{tr('Последнее сообщение','Last message')}</th></tr></thead>
        <tbody>{chats.map(c=><tr className="ai-open-row" key={c.anchor} onClick={()=>open({owner:c.owner,anchor:c.anchor})}>
          <td><button type="button">{tr('Открыть чат','Open chat')}</button></td><td>{name(c.owner)}</td>
          <td>{c.documentName || '—'}</td><td>{num(c.messages)}</td><td>{c.updated ? date(c.updated) : '—'}</td>
        </tr>)}</tbody></table>
    </details>
    <details><summary>{tr('Вызовы по дням · UTC','Daily calls · UTC')}</summary>
      <table><thead><tr><th>{tr('Дата','Date')}</th><th>{tr('Пользователь','User')}</th><th>{tr('Вызовы','Calls')}</th><th>{tr('Токены','Tokens')}</th></tr></thead>
      <tbody>{[...Object.entries(data.usage).map(([owner,row])=>({owner,...row,day:data.day})),
        ...metrics.days].filter(matches).map(d=><tr key={d.day+d.owner}><td>{d.day}</td><td>{name(d.owner)}</td><td>{d.requests}</td><td>{num(d.tokens)}</td></tr>)}</tbody></table>
    </details>
  </>;
}

function UserDetails({data,id}:{data:Directory;id:string}) {
  const [open,setOpen] = useState(false);
  return <details className="ai-user-details" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>{tr('Подробности','Details')}</summary>
    {open && <UserStats data={data} id={id}/>}
  </details>;
}

function UserStats({data,id}:{data:Directory;id:string}) {
  const stats = data.metrics.totals.find(t=>t.owner===id);
  const history = data.metrics.messages.find(m=>m.owner===id);
  const docs = data.metrics.documents.filter(d=>d.owner===id);
  const rows = (items:[string,number|string][])=>items.map(([label,value])=>
    <div key={label}><dt>{label}</dt><dd>{typeof value==='number'?num(value):value}</dd></div>);
  return <>
    <div className="ai-stats">
      <section>
        <h4>{tr('Диалоги','Chats')}</h4>
        <dl>{rows([
          [tr('Документы','Documents'),history?.documents??0],
          [tr('Диалоги','Chats'),history?.chats??0],
          [tr('Сообщения пользователя','User messages'),history?.sent??0],
          [tr('Ответы ассистента','Assistant replies'),history?.replies??0],
          [tr('Дни с заданиями · UTC','Active days · UTC'),stats?.activeDays??0],
        ])}</dl>
      </section>
      <section>
        <h4>{tr('Результаты','Outcomes')}</h4>
        <dl>{rows([
          [tr('Применено','Applied'),history?.applied??0],
          [tr('Отклонено','Discarded'),history?.discarded??0],
          [tr('На доработку','Sent for revision'),history?.revised??0],
          [tr('Ждут решения','Pending review'),stats?.pending??0],
          [tr('Ошибки','Failures'),stats?.failures??0],
          [tr('Остановлено','Stopped'),stats?.cancelled??0],
        ])}</dl>
      </section>
      <section>
        <h4>{tr('Выполнение заданий','Task execution')}</h4>
        <dl>{rows([
          [tr('Первое задание','First task'),stats?date(stats.first):'—'],
          [tr('Среднее время','Average duration'),stats?.avgDuration==null?'—':num(Math.round(stats.avgDuration/100)/10)+tr(' с',' s')],
          [tr('Итерации','Iterations'),stats?.iterations??0],
          [tr('Вызовы модели','Model calls'),stats?.calls??0],
          [tr('Токены','Tokens'),stats?.tokens??0],
        ])}</dl>
      </section>
    </div>
    {docs.length>0 && <div className="ai-user-docs">
      <table>
        <thead><tr>
          <th>{tr('Последние документы','Recent documents')}</th><th>{tr('Последнее задание','Last task')}</th>
          <th>{tr('Задания','Tasks')}</th><th>{tr('Ошибки','Failures')}</th><th>{tr('Токены','Tokens')}</th>
        </tr></thead>
        <tbody>{docs.map(d=><tr key={d.document}>
          <td title={d.documentName+' · '+d.document}>{d.documentName}</td><td>{date(d.last)}</td>
          <td>{num(d.tasks)}</td><td>{num(d.failures)}</td><td>{num(d.tokens)}</td>
        </tr>)}</tbody>
      </table>
    </div>}
    <small>{tr('ID пользователя','User ID')} · {id}</small>
  </>;
}

export function Admin({ user }: { user: string }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof directory>>>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [filter, filterBy] = useState('');
  const [version,refresh] = useState(0);
  useEffect(() => {
    let active=true;
    const timer=setTimeout(()=>directory(user).then(result=>{
      if (active) { setData(result);setError(''); }
    }).catch(e=>{ if (active) { setData(undefined);setError(failure(e)); } }),0);
    return ()=>{ active=false;clearTimeout(timer); };
  }, [user,version]);
  return <section className="ai-admin">
    {error && <p role="alert">{error}</p>}
    <div className="ai-heading"><h2>{tr('Использование ассистента','Assistant usage')}</h2>
      <button className="btn" disabled={busy} onClick={()=>refresh(v=>v+1)}>{tr('Обновить','Refresh')}</button></div>
    {!data && !error && '…'}
    {data && <>
    <Activity data={data} user={user}/>
    <h3>{tr('Пользователи и доступ', 'Users and access')}</h3>
    <p>{tr('Запросы используют лимиты вашей подписки Codex. Статистика за сутки по UTC.', 'Requests count against your Codex plan. Usage is shown per UTC day.')}</p>
    <input type="search" placeholder={tr('Имя или ID', 'Name or ID')} value={filter} onChange={e => filterBy(e.target.value)} />
    {data?.users.filter(u => (u.displayName + u.id).toLowerCase().includes(filter.toLowerCase())).map(u => {
      const settings = data.grants[u.id];
      const usage = data.usage[u.id];
      const stats = data.metrics.totals.find(t=>t.owner===u.id);
      const limited = u.id!==user && settings && settings.role!=='off';
      return <article key={u.id} className="ai-account">
      <form onSubmit={async e => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        setBusy(true);
        setError('');
        try {
          await grant(user, u.id, form.get('role') as Role, Number(form.get('limit')));
          setData(await directory(user));
        } catch (err) { setError(failure(err)); } finally { setBusy(false); }
      }}>
        <div className="ai-account-info">
          <b>{u.displayName}</b> {u.id === user && tr('· владелец','· owner')}
          <small>{stats ? tr('Заданий','Tasks')+' '+num(stats.tasks)+' · '+tr('Последнее','Last')+' '+date(stats.last)
            : tr('Заданий пока нет','No tasks yet')}</small>
          <small>{tr('Сегодня','Today')} · {tr('вызовы','calls')} {num(usage?.requests??0)}{limited && ' / '+settings.limit}
            {' · '}{tr('токены','tokens')} {num(usage?.tokens??0)}</small>
        </div>
        {u.id !== user && <fieldset disabled={busy}>
          <select aria-label={tr('Доступ','Access')} name="role" defaultValue={settings?.role ?? 'off'}>
            <option value="off">{tr('Выключен', 'Off')}</option>
            <option value="ask">{tr('Только ответы', 'Answers only')}</option>
            <option value="edit">{tr('Ответы и правки', 'Answers and edits')}</option>
          </select>
          <label>{tr('В сутки','Per day')} <input type="number" name="limit" required min={1} max={500} defaultValue={settings?.limit ?? 10} aria-label={tr('Запросов в сутки','Daily requests')} /></label>
          <button className="btn small">{tr('Сохранить','Save')}</button>
        </fieldset>}
      </form>
      <UserDetails data={data} id={u.id}/>
      </article>;
    })}
    </>}
  </section>;
}
