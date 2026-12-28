import { useEffect, useState } from 'react';
import { directory, grant, type Role } from './client';
import { failure, tr } from './locale';

export function Admin({ user }: { user: string }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof directory>>>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [filter, filterBy] = useState('');
  useEffect(() => { directory(user).then(setData).catch(e => setError(failure(e))); }, [user]);
  return <section className="ai-admin">
    <h3>{tr('Доступ к ассистенту', 'Assistant access')}</h3>
    <p>{tr('Запросы используют лимиты вашей подписки Codex. Статистика за сутки по UTC.', 'Requests count against your Codex plan. Usage is shown per UTC day.')}</p>
    <input type="search" placeholder={tr('Имя или ID', 'Name or ID')} value={filter} onChange={e => filterBy(e.target.value)} />
    {error && <p role="alert">{error}</p>}
    {!data && !error && '…'}
    {data?.users.filter(u => (u.displayName + u.id).toLowerCase().includes(filter.toLowerCase())).map(u => {
      const settings = data.grants[u.id];
      const usage = data.usage[u.id];
      return <form key={u.id} onSubmit={async e => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        setBusy(true);
        setError('');
        try {
          await grant(user, u.id, form.get('role') as Role, Number(form.get('limit')));
          setData(await directory(user));
        } catch (err) { setError(failure(err)); } finally { setBusy(false); }
      }}>
        <b>{u.displayName}</b> {u.id === user && tr('· владелец','· owner')}
        <small>{u.id}</small>
        <small>{usage?.requests ?? 0} {tr('запросов', 'requests')} · {usage?.tokens ?? 0} {tr('токенов', 'tokens')}</small>
        {u.id !== user && <fieldset disabled={busy}>
          <select aria-label={tr('Доступ','Access')} name="role" defaultValue={settings?.role ?? 'off'}>
            <option value="off">{tr('Выключен', 'Off')}</option>
            <option value="ask">{tr('Только ответы', 'Answers only')}</option>
            <option value="edit">{tr('Ответы и правки', 'Answers and edits')}</option>
          </select>
          <input type="number" name="limit" required min={1} max={500} defaultValue={settings?.limit ?? 10} aria-label={tr('Запросов в сутки','Daily requests')} />
          <button className="btn small">{tr('Сохранить','Save')}</button>
        </fieldset>}
        {u.id !== user && <small>{tr('Доступ · запросов в сутки', 'Access · daily requests')} · {settings?.role && settings.role !== 'off' ? settings.limit : tr('выключен','off')}</small>}
      </form>;
    })}
  </section>;
}
