import { useEffect, useState, type FormEvent } from 'react';
import { Search, Download, X, History } from 'lucide-react';
import { apiRequest, downloadAuthenticatedFile } from '../api.ts';
import type { BlockSummary } from '../types.ts';

interface InventorySummaryRow {
  id: number;
  code: string;
  name: string;
  total_quantity: number;
  good_quantity: number;
  damaged_quantity: number;
  missing_quantity: number;
}

interface InventoryRow {
  id: number;
  block_code: string;
  floor_number: number;
  room_number: string;
  item_name: string;
  total_quantity: number;
  good_quantity: number;
  damaged_quantity: number;
  missing_quantity: number;
  last_inspected_at: string | null;
  remarks: string;
}

export function InventoryModule() {
  const [blocks, setBlocks] = useState<BlockSummary[]>([]);
  const [summary, setSummary] = useState<InventorySummaryRow[]>([]);
  const [items, setItems] = useState<InventoryRow[]>([]);
  const [blockId, setBlockId] = useState('');
  const [search, setSearch] = useState('');
  const [damagedOnly, setDamagedOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [editing, setEditing] = useState<InventoryRow | null>(null);
  const [dmg, setDmg] = useState(0);
  const [mis, setMis] = useState(0);
  const [remarks, setRemarks] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [historyItem, setHistoryItem] = useState<InventoryRow | null>(null);
  const [historyRows, setHistoryRows] = useState<Array<{
    id: number;
    prev_good: number;
    prev_damaged: number;
    prev_missing: number;
    new_good: number;
    new_damaged: number;
    new_missing: number;
    remark: string;
    created_at: string;
    updated_by_id: string;
    updated_by_name: string;
  }>>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const openHistory = (item: InventoryRow) => {
    setHistoryItem(item);
    setHistoryLoading(true);
    setHistoryRows([]);
    apiRequest<{ history: typeof historyRows }>(`/api/inventory/${item.id}/history`)
      .then((res) => setHistoryRows(res.history))
      .catch(() => setHistoryRows([]))
      .finally(() => setHistoryLoading(false));
  };

  const load = () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (blockId) params.set('block_id', blockId);
    if (damagedOnly) params.set('damaged_only', 'true');
    if (search.trim()) params.set('search', search.trim());
    apiRequest<{ summary: InventorySummaryRow[]; items: InventoryRow[] }>(`/api/inventory?${params.toString()}`)
      .then((res) => {
        setSummary(res.summary);
        setItems(res.items);
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    apiRequest<{ blocks: BlockSummary[] }>('/api/blocks').then((res) => setBlocks(res.blocks)).catch(() => {});
  }, []);

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blockId, damagedOnly, search]);

  const handleUpdate = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setErr(null);
    if (dmg + mis > editing.total_quantity) {
      setErr(`Damaged (${dmg}) + Missing (${mis}) cannot exceed total quantity (${editing.total_quantity}).`);
      return;
    }
    try {
      await apiRequest(`/api/inventory/${editing.id}`, {
        method: 'PUT',
        body: JSON.stringify({ damaged_quantity: dmg, missing_quantity: mis, remarks }),
      });
      setFeedback(`Updated ${editing.item_name} inspection for ${editing.block_code} ${editing.room_number}.`);
      setEditing(null);
      load();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Update failed.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 tracking-tight">Dormitory Property Inventory</h2>
          <p className="text-sm text-slate-500 mt-0.5">
            Type A: 6 beds, 4 lockers, 2 sockets, 1 table · Type B: 6 beds, 4 lockers, 2 sockets, 2 tables per dorm
          </p>
        </div>
        <button
          type="button"
          onClick={() => downloadAuthenticatedFile(`/api/export/inventory?format=csv${blockId ? `&block_id=${blockId}` : ''}`, 'inventory.csv').catch(() => {})}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer self-start sm:self-auto"
        >
          <Download className="h-3.5 w-3.5" /> Export Inventory
        </button>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {summary.map((s) => (
          <div key={s.id} className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">{s.name}</p>
            <p className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums">{Number(s.total_quantity).toLocaleString()}</p>
            <p className="mt-1 text-xs tabular-nums text-slate-600">
              <span className="text-emerald-700">{Number(s.good_quantity).toLocaleString()} good</span> ·{' '}
              <span className={s.damaged_quantity > 0 ? 'text-amber-700 font-semibold' : ''}>{s.damaged_quantity} dmg</span> ·{' '}
              <span className={s.missing_quantity > 0 ? 'text-rose-700 font-semibold' : ''}>{s.missing_quantity} miss</span>
            </p>
          </div>
        ))}
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center gap-3">
        <select value={blockId} onChange={(e) => setBlockId(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs">
          <option value="">All Accessible Blocks</option>
          {blocks.map((b) => <option key={b.id} value={b.id}>{b.block_code} ({b.gender})</option>)}
        </select>
        <div className="relative">
          <Search className="h-4 w-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Block or room #..."
            className="w-44 rounded-lg border border-slate-300 pl-8 pr-3 py-1.5 text-xs focus:border-brand-blue focus:outline-none"
          />
        </div>
        <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
          <input type="checkbox" checked={damagedOnly} onChange={(e) => setDamagedOnly(e.target.checked)} className="rounded border-slate-300" />
          Damaged or missing items only
        </label>
      </div>

      {feedback && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{feedback}</div>}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto table-scroll">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                <th className="px-4 py-3">Block / Room</th>
                <th className="px-4 py-3">Property Item</th>
                <th className="px-4 py-3 text-right">Total</th>
                <th className="px-4 py-3 text-right">Good</th>
                <th className="px-4 py-3 text-right">Damaged</th>
                <th className="px-4 py-3 text-right">Missing</th>
                <th className="px-4 py-3">Last Inspection</th>
                <th className="px-4 py-3">Remarks</th>
                <th className="px-4 py-3 text-right">Inspect</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr><td colSpan={9} className="px-4 py-8 text-center text-xs text-slate-500">Loading inventory...</td></tr>
              ) : items.length === 0 ? (
                <tr><td colSpan={9} className="px-4 py-8 text-center text-xs text-slate-500">No inventory records match this filter.</td></tr>
              ) : (
                items.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-mono text-xs font-semibold text-slate-900 whitespace-nowrap">
                      {item.block_code} · {item.room_number}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-800">{item.item_name}</td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums">{item.total_quantity}</td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs text-emerald-700 tabular-nums">{item.good_quantity}</td>
                    <td className={`px-4 py-2.5 text-right font-mono text-xs tabular-nums ${item.damaged_quantity > 0 ? 'font-bold text-amber-700' : 'text-slate-500'}`}>{item.damaged_quantity}</td>
                    <td className={`px-4 py-2.5 text-right font-mono text-xs tabular-nums ${item.missing_quantity > 0 ? 'font-bold text-rose-700' : 'text-slate-500'}`}>{item.missing_quantity}</td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-500">{item.last_inspected_at || '—'}</td>
                    <td className="px-4 py-2.5 text-xs text-slate-600 max-w-xs truncate">{item.remarks || '—'}</td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-3">
                      <button
                        type="button"
                        onClick={() => openHistory(item)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                      >
                        <History className="h-3.5 w-3.5" /> History
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditing(item);
                          setDmg(item.damaged_quantity);
                          setMis(item.missing_quantity);
                          setRemarks(item.remarks || '');
                          setErr(null);
                        }}
                        className="text-xs font-semibold text-brand-blue hover:underline cursor-pointer"
                      >
                        Update
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 p-6">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-base font-bold text-slate-900">Update Room Inventory</h3>
              <button type="button" onClick={() => setEditing(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer"><X className="h-5 w-5" /></button>
            </div>
            <p className="text-xs text-slate-600 mb-4">
              {editing.block_code} {editing.room_number} · {editing.item_name} (Recorded Total: <span className="font-mono font-bold">{editing.total_quantity}</span>)
            </p>
            {err && <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">{err}</div>}
            <form onSubmit={handleUpdate} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Damaged Quantity</label>
                  <input type="number" min={0} max={editing.total_quantity} value={dmg} onChange={(e) => setDmg(Math.max(0, Number(e.target.value)))} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Missing Quantity</label>
                  <input type="number" min={0} max={editing.total_quantity} value={mis} onChange={(e) => setMis(Math.max(0, Number(e.target.value)))} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono" />
                </div>
              </div>
              <p className="text-slate-600">
                Computed Good Condition: <span className="font-mono font-bold text-emerald-700">{Math.max(0, editing.total_quantity - dmg - mis)}</span>
              </p>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Inspection Remarks</label>
                <textarea rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setEditing(null)} className="rounded-lg border border-slate-300 px-4 py-2 font-semibold cursor-pointer">Cancel</button>
                <button type="submit" className="rounded-lg bg-navy-900 px-4 py-2 font-semibold text-white cursor-pointer">Save Inspection</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {historyItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-2xl bg-white rounded-xl border border-slate-200 p-6 max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">Inventory Change History</h3>
                <p className="text-xs text-slate-500">
                  {historyItem.block_code} {historyItem.room_number} · {historyItem.item_name}
                </p>
              </div>
              <button type="button" onClick={() => setHistoryItem(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer"><X className="h-5 w-5" /></button>
            </div>
            {historyLoading ? (
              <p className="py-6 text-center text-xs text-slate-500">Loading history...</p>
            ) : historyRows.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">No inspection changes recorded for this item yet.</p>
            ) : (
              <div className="overflow-x-auto border border-slate-200 rounded-lg">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-left font-semibold text-slate-600">
                      <th className="px-3 py-2">Date</th>
                      <th className="px-3 py-2">Previous (G/D/M)</th>
                      <th className="px-3 py-2">Updated (G/D/M)</th>
                      <th className="px-3 py-2">Updated By</th>
                      <th className="px-3 py-2">Remark</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {historyRows.map((h) => (
                      <tr key={h.id}>
                        <td className="px-3 py-2 font-mono text-slate-500 whitespace-nowrap">{h.created_at.slice(0, 16).replace('T', ' ')}</td>
                        <td className="px-3 py-2 font-mono tabular-nums">{h.prev_good}/{h.prev_damaged}/{h.prev_missing}</td>
                        <td className="px-3 py-2 font-mono font-semibold text-navy-900 tabular-nums">{h.new_good}/{h.new_damaged}/{h.new_missing}</td>
                        <td className="px-3 py-2">{h.updated_by_name} ({h.updated_by_id})</td>
                        <td className="px-3 py-2 text-slate-600">{h.remark || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
