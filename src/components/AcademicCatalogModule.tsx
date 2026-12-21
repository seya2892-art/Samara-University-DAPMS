import { useEffect, useState, type FormEvent } from 'react';
import { Plus, Trash2, GraduationCap } from 'lucide-react';
import { apiRequest } from '../api.ts';
import type { AdmissionStatusItem, CatalogCollege } from '../types.ts';

export function AcademicCatalogModule() {
  const [colleges, setColleges] = useState<CatalogCollege[]>([]);
  const [statuses, setStatuses] = useState<AdmissionStatusItem[]>([]);
  const [collegeCode, setCollegeCode] = useState('');
  const [collegeName, setCollegeName] = useState('');
  const [deptCollegeId, setDeptCollegeId] = useState('');
  const [deptCode, setDeptCode] = useState('');
  const [deptName, setDeptName] = useState('');
  const [progDeptId, setProgDeptId] = useState('');
  const [progName, setProgName] = useState('');
  const [progLevel, setProgLevel] = useState('Undergraduate');
  const [stCode, setStCode] = useState('');
  const [stName, setStName] = useState('');
  const [stDesc, setStDesc] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const load = () => {
    apiRequest<{ colleges: CatalogCollege[]; admission_statuses?: AdmissionStatusItem[] }>('/api/admin/catalog')
      .then((res) => {
        setColleges(res.colleges);
        setStatuses(res.admission_statuses || []);
      })
      .catch(() => {});
  };

  useEffect(() => {
    load();
  }, []);

  const allDepts = colleges.flatMap((c) => c.departments.map((d) => ({ ...d, collegeName: c.name })));

  const addCollege = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      await apiRequest('/api/admin/catalog/colleges', {
        method: 'POST',
        body: JSON.stringify({ code: collegeCode.trim(), name: collegeName.trim() }),
      });
      setCollegeCode('');
      setCollegeName('');
      setFeedback({ type: 'ok', text: 'College added to official catalog.' });
      load();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to add college.' });
    }
  };

  const addDept = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      await apiRequest('/api/admin/catalog/departments', {
        method: 'POST',
        body: JSON.stringify({ college_id: Number(deptCollegeId), code: deptCode.trim(), name: deptName.trim() }),
      });
      setDeptCode('');
      setDeptName('');
      setFeedback({ type: 'ok', text: 'Department added to catalog.' });
      load();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to add department.' });
    }
  };

  const addProg = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      await apiRequest('/api/admin/catalog/programs', {
        method: 'POST',
        body: JSON.stringify({ department_id: Number(progDeptId), name: progName.trim(), degree_level: progLevel }),
      });
      setProgName('');
      setFeedback({ type: 'ok', text: 'Program added to catalog.' });
      load();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to add program.' });
    }
  };

  const addStatus = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      await apiRequest('/api/admin/catalog/admission-statuses', {
        method: 'POST',
        body: JSON.stringify({ code: stCode.trim(), name: stName.trim(), description: stDesc.trim() }),
      });
      setStCode('');
      setStName('');
      setStDesc('');
      setFeedback({ type: 'ok', text: 'Admission status added to catalog.' });
      load();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to add admission status.' });
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
      <div className="flex items-start gap-3">
        <GraduationCap className="h-5 w-5 text-[#1d4ed8] shrink-0 mt-0.5" />
        <div>
          <h3 className="text-base font-bold text-slate-900">Academic Catalog (Colleges · Departments · Programs)</h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Only verified university entries added here populate the cascading dropdowns on the public Student Registration form.
          </p>
        </div>
      </div>

      {feedback && (
        <div
          className={`rounded-lg border px-3.5 py-2.5 text-xs ${
            feedback.type === 'ok' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          {feedback.text}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 text-xs">
        <form onSubmit={addCollege} className="rounded-lg border border-slate-200 p-3.5 space-y-2.5">
          <p className="font-bold text-slate-800">1. Add College</p>
          <input required placeholder="Code (e.g. CET)" value={collegeCode} onChange={(e) => setCollegeCode(e.target.value)} className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono uppercase" />
          <input required placeholder="Official College Name" value={collegeName} onChange={(e) => setCollegeName(e.target.value)} className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5" />
          <button type="submit" className="w-full inline-flex items-center justify-center gap-1 rounded-lg bg-[#0f2140] px-3 py-1.5 font-semibold text-white cursor-pointer">
            <Plus className="h-3.5 w-3.5" /> Add College
          </button>
        </form>

        <form onSubmit={addDept} className="rounded-lg border border-slate-200 p-3.5 space-y-2.5">
          <p className="font-bold text-slate-800">2. Add Department</p>
          <select required value={deptCollegeId} onChange={(e) => setDeptCollegeId(e.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
            <option value="">Select College...</option>
            {colleges.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <input required placeholder="Official Department Name" value={deptName} onChange={(e) => setDeptName(e.target.value)} className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5" />
          <input placeholder="Code (optional)" value={deptCode} onChange={(e) => setDeptCode(e.target.value)} className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono uppercase" />
          <button type="submit" disabled={colleges.length === 0} className="w-full inline-flex items-center justify-center gap-1 rounded-lg bg-[#1d4ed8] px-3 py-1.5 font-semibold text-white disabled:opacity-50 cursor-pointer">
            <Plus className="h-3.5 w-3.5" /> Add Department
          </button>
        </form>

        <form onSubmit={addProg} className="rounded-lg border border-slate-200 p-3.5 space-y-2.5">
          <p className="font-bold text-slate-800">3. Add Program</p>
          <select required value={progDeptId} onChange={(e) => setProgDeptId(e.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
            <option value="">Select Department...</option>
            {allDepts.map((d) => <option key={d.id} value={d.id}>{d.name} ({d.collegeName})</option>)}
          </select>
          <input required placeholder="Program Name (e.g. BSc Degree)" value={progName} onChange={(e) => setProgName(e.target.value)} className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5" />
          <select value={progLevel} onChange={(e) => setProgLevel(e.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
            <option value="Undergraduate">Undergraduate</option>
            <option value="Postgraduate">Postgraduate</option>
            <option value="Remedial">Remedial</option>
          </select>
          <button type="submit" disabled={allDepts.length === 0} className="w-full inline-flex items-center justify-center gap-1 rounded-lg bg-sky-700 px-3 py-1.5 font-semibold text-white disabled:opacity-50 cursor-pointer">
            <Plus className="h-3.5 w-3.5" /> Add Program
          </button>
        </form>
      </div>

      {colleges.length === 0 ? (
        <p className="text-xs text-slate-500 text-center py-4 border border-dashed border-slate-200 rounded-lg">
          No colleges configured yet. Add official Samara University colleges above to enable cascading registration dropdowns.
        </p>
      ) : (
        <div className="space-y-3">
          {colleges.map((c) => (
            <div key={c.id} className="rounded-lg border border-slate-200 p-3.5 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <p className="font-bold text-slate-900">
                  <span className="font-mono text-[#1d4ed8] mr-1.5">{c.code}</span>
                  {c.name}
                </p>
                <button
                  type="button"
                  onClick={() => apiRequest(`/api/admin/catalog/colleges/${c.id}`, { method: 'DELETE' }).then(load)}
                  className="text-rose-600 hover:text-rose-800 cursor-pointer"
                  aria-label="Delete college"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              {c.departments.length === 0 ? (
                <p className="text-slate-400 pl-2">No departments added.</p>
              ) : (
                <div className="pl-3 space-y-1.5 border-l-2 border-slate-100">
                  {c.departments.map((d) => (
                    <div key={d.id} className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-semibold text-slate-800">{d.name}</span>
                        <span className="text-slate-500 ml-2">
                          ({d.programs.map((p) => p.name).join(', ') || 'no programs'})
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => apiRequest(`/api/admin/catalog/departments/${d.id}`, { method: 'DELETE' }).then(load)}
                        className="text-rose-500 hover:text-rose-700 cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Admin-managed Admission Statuses */}
      <div className="pt-4 border-t border-slate-200 space-y-3">
        <div>
          <h4 className="text-sm font-bold text-slate-900">4. Admission Status Catalog (Ad. Status)</h4>
          <p className="text-xs text-slate-500">Maintained by Admin for student registration and bulk import validation.</p>
        </div>
        <form onSubmit={addStatus} className="grid grid-cols-1 sm:grid-cols-4 gap-2 text-xs">
          <input required placeholder="Code (e.g. TRF)" value={stCode} onChange={(e) => setStCode(e.target.value)} className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono uppercase" />
          <input required placeholder="Official Status Name" value={stName} onChange={(e) => setStName(e.target.value)} className="rounded-lg border border-slate-300 px-2.5 py-1.5" />
          <input placeholder="Description (optional)" value={stDesc} onChange={(e) => setStDesc(e.target.value)} className="rounded-lg border border-slate-300 px-2.5 py-1.5" />
          <button type="submit" className="inline-flex items-center justify-center gap-1 rounded-lg bg-[#0f2140] px-3 py-1.5 font-semibold text-white cursor-pointer">
            <Plus className="h-3.5 w-3.5" /> Add Status
          </button>
        </form>
        <div className="flex flex-wrap gap-2">
          {statuses.map((st) => (
            <div key={st.id} className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs ${st.is_active ? 'border-slate-200 bg-slate-50' : 'border-slate-200 bg-slate-100 opacity-60'}`}>
              <span className="font-mono font-semibold text-[#1d4ed8]">{st.code}</span>
              <span className="font-medium text-slate-800">{st.name}</span>
              <button
                type="button"
                onClick={() => apiRequest(`/api/admin/catalog/admission-statuses/${st.id}`, {
                  method: 'PUT',
                  body: JSON.stringify({ is_active: st.is_active ? 0 : 1 }),
                }).then(load)}
                className="text-[11px] font-semibold text-slate-600 hover:text-slate-900 underline cursor-pointer"
              >
                {st.is_active ? 'Disable' : 'Enable'}
              </button>
              <button
                type="button"
                onClick={() => apiRequest(`/api/admin/catalog/admission-statuses/${st.id}`, { method: 'DELETE' }).then(load).catch((err) => setFeedback({ type: 'err', text: err.message }))}
                className="text-rose-500 hover:text-rose-700 cursor-pointer"
                aria-label={`Delete ${st.name}`}
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
