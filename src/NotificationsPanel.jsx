import React, { useCallback, useEffect, useRef, useState } from 'react';
import { notificationApi, bellText, showBrowserNotifications } from './lib/run-client.js';
// Notification history from the server. Browser notifications fire only while this app is open (no background delivery is promised; Android may suspend the page).
export default function NotificationsPanel({ api }) {
  const n = React.useMemo(() => notificationApi(api), [api]); const [data, setData] = useState({ notifications: [], unread: 0 }); const [open, setOpen] = useState(false); const [err, setErr] = useState(''); const [perm, setPerm] = useState(typeof Notification === 'undefined' ? 'unsupported' : Notification.permission); const seen = useRef(new Set());
  const load = useCallback(async () => { try { const d = await n.list(); setData(d); setErr(''); showBrowserNotifications(d.notifications, seen.current); } catch (e) { setErr(e.status === 401 ? '' : e.message); } }, [n]);
  useEffect(() => { load(); const t = setInterval(() => { if (!document.hidden) load(); }, 20000); return () => clearInterval(t); }, [load]);
  const ack = async ids => { try { await n.ack(ids); await load(); } catch (e) { setErr(e.message); } };
  const ask = async () => { try { setPerm(await Notification.requestPermission()); } catch { setPerm('denied'); } };
  return (
    <section className="notif-bell" aria-label="Notifications">
      <div className="mission-actions"><button aria-expanded={open} onClick={() => setOpen(!open)}>🔔 {bellText(data)}</button><button onClick={load}>Refresh</button>{perm === 'default' && <button onClick={ask}>Allow alerts while this app is open</button>}</div>
      {perm === 'denied' && <p className="muted">Browser alerts are blocked; notifications still appear here.</p>}
      {err && <p role="alert">{err}</p>}
      {open && <div>{!data.notifications.length && <p className="muted">No notifications yet.</p>}{data.unread > 0 && <button onClick={() => ack(data.notifications.filter(x => !x.readAt).map(x => x.id))}>Mark all read</button>}
        {data.notifications.map(x => <div key={x.id} className={`notif-item ${x.readAt ? '' : 'notif-unread'}`}><div>{x.body}</div><div className="muted">{new Date(x.at).toLocaleString()} · {x.event.replaceAll('_', ' ')}</div></div>)}</div>}
    </section>);
}
