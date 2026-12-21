import { useEffect, useState } from 'react';
import { ArrowLeft, Search, DoorClosed, Wrench, Building2, UserCheck } from 'lucide-react';
import { apiRequest } from '../api.ts';
import type { BlockSummary } from '../types.ts';

interface BlockDetailPayload {
  block: BlockSummary & {
    template_name: string;
    dorms_per_floor: number;
    toilets_per_floor: number;
    fridges_per_floor: number;
    showers_per_floor: number;
    beds_per_dorm: number;
    lockers_per_dorm: number;
    sockets_per_dorm: number;
    tables_per_dorm: number;
  };
  floors: Array<{
    id: number;
    floor_number: number;
    floor_name?: string;
    start_dorm_number?: number;
    end_dorm_number?: number;
    issue_count: number;
    facilities: Array<{ id: number; facility_type: string; total_count: number; working_count: number; damaged_count: number; notes: string }>;
    rooms: Array<{ id: number; room_number: string; capacity: number; occupied: number; property_issues: number | null }>;
  }>;
  specialRooms: Array<{ id: number; room_number: string; room_type: string; working_count: number; damaged_count: number; notes: string }>;
  assignedProctors: Array<{ id: number; staff_code: string; full_name: string; email: string; phone: string; last_login_at: string | null }>;
}

interface BlocksExplorerProps {
  initialBlockId?: number | null;
  onTakeAttendance: (blockId: number) => void;
}

export function BlocksExplorer({ initialBlockId, onTakeAttendance }: BlocksExplorerProps) {
  const [blocks, setBlocks] = useState<BlockSummary[]>([]);
  const [genderFilter, setGenderFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<number | null>(initialBlockId ?? null);
  const [detail, setDetail] = useState<BlockDetailPayload | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const loadBlocks = () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (genderFilter) params.set('gender', genderFilter);
    if (typeFilter) params.set('type', typeFilter);
    if (search) params.set('search', search);
    apiRequest<{ blocks: BlockSummary[] }>(`/api/blocks?${params.toString()}`)
      .then((res) => setBlocks(res.blocks))
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load blocks.'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadBlocks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [genderFilter, typeFilter, search]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    setDetailLoading(true);
    apiRequest<BlockDetailPayload>(`/api/blocks/${selectedId}`)
      .then((res) => setDetail(res))
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load block details.'))
      .finally(() => setDetailLoading(false));
  }, [selectedId]);

  if (selectedId) {
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => setSelectedId(null)}
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-700 hover:text-navy-900 cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to all blocks
          </button>
          {detail && (
            <button
              type="button"
              onClick={() => onTakeAttendance(detail.block.id)}
              className="rounded-lg bg-navy-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-navy-800 cursor-pointer"
            >
              Take Nightly Attendance for {detail.block.block_code}
            </button>
          )}
        </div>

        {detailLoading || !detail ? (
          <div className="h-64 rounded-xl bg-white border border-slate-200 animate-pulse" />
        ) : (
          <>
            {/* Block Header */}
            <div className="bg-white border border-slate-200 rounded-xl p-6">
              <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
                <div>
                  <p className="text-xs font-medium text-brand-blue">
                    {detail.block.gender} Residence · {detail.block.template_name}
                  </p>
                  <h2 className="text-2xl font-bold text-slate-900 mt-1">
                    {detail.block.block_code} — {detail.block.name}
                  </h2>
                  <p className="text-xs text-slate-500 mt-1">
                    Default per-dorm inventory: {detail.block.beds_per_dorm} beds · {detail.block.lockers_per_dorm} lockers ·{' '}
                    {detail.block.sockets_per_dorm} charging sockets · {detail.block.tables_per_dorm} table(s)
                  </p>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-5 text-sm">
                  <div>
                    <p className="text-xs text-slate-500">Dorm Rooms</p>
                    <p className="font-mono text-lg font-semibold tabular-nums">{detail.block.total_dorms}</p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Total Beds</p>
                    <p className="font-mono text-lg font-semibold tabular-nums">{detail.block.total_beds}</p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Occupied / Free</p>
                    <p className="font-mono text-lg font-semibold tabular-nums">
                      {detail.block.occupied_beds} / {detail.block.available_beds}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Occupancy</p>
                    <p className="font-mono text-lg font-semibold text-brand-blue tabular-nums">{detail.block.occupancy_rate}%</p>
                  </div>
                </div>
              </div>

              {/* Special Rooms & Assigned Proctors */}
              <div className="mt-6 pt-5 border-t border-slate-100 grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div>
                  <h3 className="text-xs font-semibold text-slate-700 mb-2.5 inline-flex items-center gap-1.5">
                    <DoorClosed className="h-3.5 w-3.5" />
                    Special Rooms (Not Counted as Student Dormitories)
                  </h3>
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                    {detail.specialRooms.map((sr) => (
                      <div key={sr.id} className="px-3.5 py-2.5 flex items-center justify-between text-xs">
                        <div>
                          <p className="font-semibold text-slate-800">
                            {sr.room_type === 'store' ? 'Store Room' : 'Proctor / Attendance Office (Dorm Teri)'}
                          </p>
                          <p className="font-mono text-slate-500">{sr.room_number}</p>
                        </div>
                        <span className={sr.damaged_count > 0 ? 'text-amber-700 font-medium' : 'text-emerald-700 font-medium'}>
                          {sr.damaged_count > 0 ? `${sr.damaged_count} issue(s)` : 'Operational'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <h3 className="text-xs font-semibold text-slate-700 mb-2.5 inline-flex items-center gap-1.5">
                    <UserCheck className="h-3.5 w-3.5" />
                    Assigned Proctor(s)
                  </h3>
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                    {detail.assignedProctors.length === 0 ? (
                      <p className="px-3.5 py-3 text-xs text-slate-500">No proctors currently assigned to this block.</p>
                    ) : (
                      detail.assignedProctors.map((p) => (
                        <div key={p.id} className="px-3.5 py-2.5 flex items-center justify-between text-xs">
                          <div>
                            <p className="font-semibold text-slate-800">{p.full_name}</p>
                            <p className="text-slate-500">{p.phone || p.email}</p>
                          </div>
                          <span className="font-mono font-semibold text-brand-blue">{p.staff_code}</span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Floor-by-Floor Explorer */}
            <div className="space-y-4">
              {detail.floors.map((floor) => (
                <div key={floor.id} className="bg-white border border-slate-200 rounded-xl p-5">
                  <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100">
                    <div>
                      <h3 className="text-base font-bold text-slate-900">
                        {floor.floor_name || `Floor ${floor.floor_number}`}
                        {floor.start_dorm_number != null && floor.end_dorm_number != null && (
                          <span className="ml-2 font-mono text-xs font-medium text-brand-blue">
                            Dorm {floor.start_dorm_number}–{floor.end_dorm_number}
                          </span>
                        )}
                      </h3>
                      <p className="text-xs text-slate-500">
                        {floor.rooms.length} dorm rooms · {floor.issue_count} open maintenance issue(s)
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-4 text-xs">
                      {floor.facilities.map((fac) => (
                        <span key={fac.id} className={fac.damaged_count > 0 ? 'text-amber-700 font-semibold' : 'text-slate-700'}>
                          <span className="capitalize">{fac.facility_type}s</span>:{' '}
                          <span className="font-mono tabular-nums">
                            {fac.working_count}/{fac.total_count} working
                          </span>
                        </span>
                      ))}
                    </div>
                  </div>

                  <div className="mt-4 grid grid-cols-3 sm:grid-cols-6 md:grid-cols-8 lg:grid-cols-10 gap-2">
                    {floor.rooms.map((rm) => (
                      <div
                        key={rm.id}
                        className={`rounded-lg border p-2 text-center ${
                          (rm.property_issues || 0) > 0
                            ? 'border-amber-300 bg-amber-50/60'
                            : rm.occupied > 0
                              ? 'border-blue-200 bg-blue-50/50'
                              : 'border-slate-200 bg-white'
                        }`}
                      >
                        <p className="font-mono text-xs font-semibold text-slate-900">{rm.room_number}</p>
                        <p className="font-mono text-[11px] text-slate-600 tabular-nums mt-0.5">
                          {rm.occupied}/{rm.capacity}
                        </p>
                        {(rm.property_issues || 0) > 0 && (
                          <p className="text-[10px] font-semibold text-amber-800 mt-0.5">
                            {rm.property_issues} dmg
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 tracking-tight">Dormitory Block &amp; Facility Explorer</h2>
          <p className="text-sm text-slate-500 mt-0.5">
            {blocks.length} accessible block(s) · Click any block to inspect floors, dorms, facilities, and assigned proctors
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="h-4 w-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search B1..B25"
              className="w-36 rounded-lg border border-slate-300 bg-white pl-8 pr-3 py-1.5 text-xs focus:border-brand-blue focus:outline-none"
            />
          </div>
          <select
            value={genderFilter}
            onChange={(e) => setGenderFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs focus:border-brand-blue focus:outline-none"
          >
            <option value="">All Genders</option>
            <option value="Female">Female (B1–B10)</option>
            <option value="Male">Male (B11–B25)</option>
          </select>
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs focus:border-brand-blue focus:outline-none"
          >
            <option value="">All Types</option>
            <option value="A">Type A (51 dorms)</option>
            <option value="B">Type B (69 dorms)</option>
          </select>
        </div>
      </div>

      {error && <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</div>}

      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4">
          {Array.from({ length: 10 }).map((_, i) => (
            <div key={i} className="h-44 rounded-xl bg-white border border-slate-200 animate-pulse" />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4">
          {blocks.map((b) => (
            <button
              key={b.id}
              type="button"
              onClick={() => setSelectedId(b.id)}
              className="text-left bg-white border border-slate-200 rounded-xl p-4 hover:border-brand-blue transition-colors cursor-pointer flex flex-col justify-between"
            >
              <div>
                <div className="flex items-center justify-between">
                  <span className="font-mono text-base font-bold text-navy-900">{b.block_code}</span>
                  <Building2 className="h-4 w-4 text-slate-400" />
                </div>
                <p className="text-xs text-slate-600 mt-1">
                  {b.gender} · Type {b.template_code}
                </p>
                <p className="text-xs text-slate-500 mt-2 tabular-nums">
                  {b.total_dorms} dorms · {b.total_beds} beds
                </p>
                <p className="text-xs text-slate-700 font-medium mt-0.5 tabular-nums">
                  {b.occupied_beds} occupied · {b.available_beds} free
                </p>
              </div>

              <div className="mt-4 pt-3 border-t border-slate-100 space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-slate-500">
                  <span>Occupancy</span>
                  <span className="font-mono tabular-nums">{b.occupancy_rate}%</span>
                </div>
                <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                  <div className="h-full rounded-full bg-brand-blue" style={{ width: `${Math.min(100, Math.max(b.occupancy_rate, b.occupied_beds > 0 ? 4 : 0))}%` }} />
                </div>
                <div className="flex items-center justify-between text-[11px] pt-1">
                  <span className={b.open_issues > 0 ? 'text-amber-700 font-medium inline-flex items-center gap-1' : 'text-slate-400'}>
                    <Wrench className="h-3 w-3" /> {b.open_issues} issue(s)
                  </span>
                  <span className={b.active_warnings > 0 ? 'text-rose-700 font-semibold' : 'text-slate-400'}>
                    {b.active_warnings} warn
                  </span>
                </div>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
