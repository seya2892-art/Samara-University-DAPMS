import { useEffect, useRef, useState, type FormEvent } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  MapPin,
  Crosshair,
  Save,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { apiRequest } from '../api.ts';
import type { CampusSettings, RoleName } from '../types.ts';

interface MapBlockRow {
  id: number;
  block_code: string;
  block_number: number;
  name: string;
  gender: 'Female' | 'Male';
  template_code: 'A' | 'B';
  total_dorms: number;
  total_beds: number;
  occupied_beds: number;
  latitude: number | null;
  longitude: number | null;
  location_verified: number;
  location_updated_at: string | null;
}

interface UserGps {
  latitude: number;
  longitude: number;
  accuracy: number;
  timestamp: string;
}

function makeMarkerIcon(label: string, color: string, ring = '#ffffff') {
  return L.divIcon({
    className: '',
    html: `<div style="display:flex;align-items:center;justify-content:center;min-width:34px;height:26px;padding:0 6px;border-radius:8px;background:${color};color:#fff;font-weight:700;font-size:11px;border:2px solid ${ring};box-shadow:0 2px 6px rgba(15,33,64,0.35);white-space:nowrap;">${label}</div>`,
    iconSize: [36, 26],
    iconAnchor: [18, 13],
  });
}

export function CampusMapModule({ role }: { role: RoleName }) {
  const isAdmin = role === 'admin';
  const mapElRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);
  const userLayerRef = useRef<L.LayerGroup | null>(null);

  const [campus, setCampus] = useState<CampusSettings>({
    id: 1,
    campus_lat: 11.7932,
    campus_lng: 41.0058,
    campus_location_verified: 0,
    geofence_radius_m: 500,
    gps_verification_enabled: 0,
  });
  const [blocks, setBlocks] = useState<MapBlockRow[]>([]);
  const [selectedBlockId, setSelectedBlockId] = useState<number | null>(null);
  const [pickMode, setPickMode] = useState<'none' | 'campus' | 'block'>('none');

  const [blockLat, setBlockLat] = useState('');
  const [blockLng, setBlockLng] = useState('');
  const [blockVerified, setBlockVerified] = useState(true);

  const [userGps, setUserGps] = useState<UserGps | null>(null);
  const [locating, setLocating] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const pickModeRef = useRef(pickMode);
  const selectedBlockIdRef = useRef(selectedBlockId);
  pickModeRef.current = pickMode;
  selectedBlockIdRef.current = selectedBlockId;

  const loadMapData = () => {
    apiRequest<{ campus: CampusSettings; blocks: MapBlockRow[] }>('/api/map/overview')
      .then((res) => {
        if (res.campus) setCampus(res.campus);
        setBlocks(res.blocks);
      })
      .catch((err) => setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to load map data.' }));
  };

  useEffect(() => {
    loadMapData();
  }, []);

  // Initialize Leaflet map once
  useEffect(() => {
    if (!mapElRef.current || mapRef.current) return;
    const map = L.map(mapElRef.current, {
      center: [11.7932, 41.0058],
      zoom: 15,
    });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);

    markersLayerRef.current = L.layerGroup().addTo(map);
    userLayerRef.current = L.layerGroup().addTo(map);

    map.on('click', (e: L.LeafletMouseEvent) => {
      const { lat, lng } = e.latlng;
      if (pickModeRef.current === 'campus') {
        setCampus((prev) => ({
          ...prev,
          campus_lat: Number(lat.toFixed(6)),
          campus_lng: Number(lng.toFixed(6)),
        }));
        setPickMode('none');
      } else if (pickModeRef.current === 'block' && selectedBlockIdRef.current) {
        setBlockLat(lat.toFixed(6));
        setBlockLng(lng.toFixed(6));
        setPickMode('none');
      }
    });

    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Render campus geofence + block markers
  useEffect(() => {
    const map = mapRef.current;
    const layer = markersLayerRef.current;
    if (!map || !layer) return;

    layer.clearLayers();

    // Campus center & geofence circle
    const cLat = campus.campus_lat;
    const cLng = campus.campus_lng;
    L.circle([cLat, cLng], {
      radius: campus.geofence_radius_m,
      color: campus.campus_location_verified ? '#1d4ed8' : '#d97706',
      fillColor: campus.campus_location_verified ? '#3b82f6' : '#f59e0b',
      fillOpacity: 0.08,
      weight: 2,
      dashArray: campus.campus_location_verified ? undefined : '6 6',
    }).addTo(layer);

    L.marker([cLat, cLng], {
      icon: makeMarkerIcon('SU', campus.campus_location_verified ? '#0f2140' : '#b45309'),
    })
      .bindPopup(
        `<strong>Samara University Center</strong><br/>` +
          `${cLat.toFixed(5)}, ${cLng.toFixed(5)}<br/>` +
          `Geofence: ${campus.geofence_radius_m} m<br/>` +
          `Status: ${campus.campus_location_verified ? 'Admin Verified' : 'Unverified default (Semera)'}`
      )
      .addTo(layer);

    // Block markers (only blocks that actually have saved coordinates — no invented points)
    for (const b of blocks) {
      if (b.latitude === null || b.longitude === null) continue;
      const color = b.gender === 'Female' ? '#0284c7' : '#1d4ed8';
      const ring = b.location_verified ? '#10b981' : '#f59e0b';
      const marker = L.marker([b.latitude, b.longitude], {
        draggable: isAdmin && selectedBlockId === b.id,
        icon: makeMarkerIcon(b.block_code, color, ring),
      }).addTo(layer);

      marker.bindPopup(
        `<strong>${b.block_code} (${b.gender} · Type ${b.template_code})</strong><br/>` +
          `Dorms: ${b.total_dorms} · Occupied: ${b.occupied_beds}/${b.total_beds}<br/>` +
          `Coords: ${b.latitude.toFixed(5)}, ${b.longitude.toFixed(5)}<br/>` +
          `Location: ${b.location_verified ? 'Verified' : 'Unverified'}`
      );
      marker.on('click', () => {
        if (isAdmin) {
          setSelectedBlockId(b.id);
          setBlockLat(b.latitude !== null ? String(b.latitude) : '');
          setBlockLng(b.longitude !== null ? String(b.longitude) : '');
          setBlockVerified(Boolean(b.location_verified));
        }
      });
      marker.on('dragend', () => {
        const pos = marker.getLatLng();
        setBlockLat(pos.lat.toFixed(6));
        setBlockLng(pos.lng.toFixed(6));
      });
    }
  }, [campus, blocks, isAdmin, selectedBlockId]);

  // Render live user GPS marker
  useEffect(() => {
    const layer = userLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    if (!userGps) return;
    L.circle([userGps.latitude, userGps.longitude], {
      radius: Math.max(userGps.accuracy, 10),
      color: '#059669',
      fillColor: '#10b981',
      fillOpacity: 0.16,
      weight: 1.5,
    }).addTo(layer);
    L.circleMarker([userGps.latitude, userGps.longitude], {
      radius: 7,
      color: '#ffffff',
      weight: 2,
      fillColor: '#059669',
      fillOpacity: 1,
    })
      .bindPopup(
        `<strong>My Current Location</strong><br/>` +
          `Lat: ${userGps.latitude.toFixed(6)}<br/>` +
          `Lng: ${userGps.longitude.toFixed(6)}<br/>` +
          `Accuracy: ±${Math.round(userGps.accuracy)} m`
      )
      .addTo(layer);
  }, [userGps]);

  const handleFindLocation = () => {
    setFeedback(null);
    if (!navigator.geolocation) {
      setFeedback({ type: 'err', text: 'Geolocation is not supported by your browser.' });
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const next: UserGps = {
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          timestamp: new Date().toISOString(),
        };
        setUserGps(next);
        mapRef.current?.setView([next.latitude, next.longitude], 17);
        setLocating(false);
        setFeedback({
          type: 'ok',
          text: `Location retrieved (${next.latitude.toFixed(5)}, ${next.longitude.toFixed(5)}) with accuracy ±${Math.round(next.accuracy)} m.`,
        });
      },
      (err) => {
        setLocating(false);
        setFeedback({
          type: 'err',
          text: `Unable to retrieve current location: ${err.message}. Check browser location permission.`,
        });
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
    );
  };

  const handleSaveCampus = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      const res = await apiRequest<{ ok: boolean; campus: CampusSettings }>('/api/map/campus', {
        method: 'PUT',
        body: JSON.stringify(campus),
      });
      setCampus(res.campus);
      mapRef.current?.setView([res.campus.campus_lat, res.campus.campus_lng], 16);
      setFeedback({ type: 'ok', text: 'Campus center, geofence radius, and GPS verification policy saved.' });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to save campus settings.' });
    }
  };

  const handleSaveBlockCoords = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedBlockId) return;
    setFeedback(null);
    try {
      await apiRequest(`/api/map/blocks/${selectedBlockId}`, {
        method: 'PUT',
        body: JSON.stringify({
          latitude: Number(blockLat),
          longitude: Number(blockLng),
          location_verified: blockVerified,
        }),
      });
      const b = blocks.find((x) => x.id === selectedBlockId);
      setFeedback({ type: 'ok', text: `Saved GPS coordinates for ${b?.block_code || 'block'}.` });
      loadMapData();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to save block coordinates.' });
    }
  };

  const handleClearBlockCoords = async () => {
    if (!selectedBlockId) return;
    try {
      await apiRequest(`/api/map/blocks/${selectedBlockId}`, {
        method: 'PUT',
        body: JSON.stringify({ latitude: null, longitude: null, location_verified: false }),
      });
      setBlockLat('');
      setBlockLng('');
      setFeedback({ type: 'ok', text: 'Cleared saved GPS coordinates for the selected block.' });
      loadMapData();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to clear block coordinates.' });
    }
  };

  const selectedBlock = blocks.find((b) => b.id === selectedBlockId) || null;
  const mappedCount = blocks.filter((b) => b.latitude !== null && b.longitude !== null).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 tracking-tight">Campus GPS &amp; Dormitory Map</h2>
          <p className="text-sm text-slate-500 mt-0.5">
            Interactive OpenStreetMap view centered on Semera, Afar Region · {mappedCount} / {blocks.length} block(s) pinned
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleFindLocation}
            disabled={locating}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
          >
            {locating ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Crosshair className="h-3.5 w-3.5" />}
            Find My Current Location
          </button>
          <button
            type="button"
            onClick={() => mapRef.current?.setView([campus.campus_lat, campus.campus_lng], 15)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <MapPin className="h-3.5 w-3.5" /> Center on Campus
          </button>
        </div>
      </div>

      {!campus.campus_location_verified && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 flex items-start gap-2.5">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
          <p>
            <strong>Campus center not yet confirmed:</strong> The map defaults to Semera, Afar Region (<span className="font-mono">11.7932, 41.0058</span>). Individual block coordinates are intentionally left empty until an Admin verifies and pins each dormitory block on the map.
          </p>
        </div>
      )}

      {feedback && (
        <div
          className={`rounded-lg border px-4 py-3 text-xs sm:text-sm ${
            feedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {userGps && (
        <div className="bg-white border border-emerald-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2.5">
            <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
            <div>
              <p className="font-semibold text-slate-900">
                Your Current Coordinates:{' '}
                <span className="font-mono text-emerald-800">
                  {userGps.latitude.toFixed(6)}, {userGps.longitude.toFixed(6)}
                </span>
              </p>
              <p className="text-slate-500">
                GPS Accuracy: <span className="font-mono font-semibold">±{Math.round(userGps.accuracy)} m</span> (
                {userGps.accuracy <= 30 ? 'High accuracy' : userGps.accuracy <= 100 ? 'Moderate accuracy' : 'Low accuracy'}
                ) · Captured {userGps.timestamp.slice(11, 19)}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleFindLocation}
            className="text-xs font-semibold text-emerald-700 hover:underline cursor-pointer"
          >
            Refresh Location
          </button>
        </div>
      )}

      {pickMode !== 'none' && (
        <div className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-xs font-semibold text-blue-900 flex items-center justify-between">
          <span>
            Click anywhere on the map to set coordinates for{' '}
            {pickMode === 'campus' ? 'Samara University Campus Center' : selectedBlock?.block_code || 'selected block'}.
          </span>
          <button type="button" onClick={() => setPickMode('none')} className="underline cursor-pointer">
            Cancel
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Map Canvas */}
        <div className={`${isAdmin ? 'xl:col-span-8' : 'xl:col-span-12'} bg-white border border-slate-200 rounded-xl overflow-hidden`}>
          <div ref={mapElRef} className="h-[460px] w-full z-0" />
        </div>

        {/* Admin Controls */}
        {isAdmin && (
          <div className="xl:col-span-4 space-y-4">
            {/* Campus Center Form */}
            <form onSubmit={handleSaveCampus} className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900">Campus Center &amp; Geofence</h3>
                <button
                  type="button"
                  onClick={() => setPickMode('campus')}
                  className="text-[11px] font-semibold text-[#1d4ed8] hover:underline cursor-pointer"
                >
                  Pick on Map
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Latitude</label>
                  <input
                    type="number"
                    step="any"
                    required
                    value={campus.campus_lat}
                    onChange={(e) => setCampus({ ...campus, campus_lat: Number(e.target.value) })}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Longitude</label>
                  <input
                    type="number"
                    step="any"
                    required
                    value={campus.campus_lng}
                    onChange={(e) => setCampus({ ...campus, campus_lng: Number(e.target.value) })}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Geofence Radius (meters)</label>
                <input
                  type="number"
                  min={25}
                  max={10000}
                  required
                  value={campus.geofence_radius_m}
                  onChange={(e) => setCampus({ ...campus, geofence_radius_m: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                />
              </div>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(campus.campus_location_verified)}
                  onChange={(e) => setCampus({ ...campus, campus_location_verified: e.target.checked ? 1 : 0 })}
                />
                <span className="font-medium text-slate-700">Confirm campus coordinates as verified</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(campus.gps_verification_enabled)}
                  onChange={(e) => setCampus({ ...campus, gps_verification_enabled: e.target.checked ? 1 : 0 })}
                />
                <span className="font-medium text-slate-700">Enable GPS capture hint on nightly attendance</span>
              </label>
              <button
                type="submit"
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#0f2140] px-3 py-2 font-semibold text-white hover:bg-[#17305c] cursor-pointer"
              >
                <Save className="h-3.5 w-3.5" /> Save Campus Settings
              </button>
            </form>

            {/* Block Marker Placement Form */}
            <form onSubmit={handleSaveBlockCoords} className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 text-xs">
              <h3 className="text-sm font-bold text-slate-900">Pin Dormitory Block Location</h3>
              <select
                value={selectedBlockId || ''}
                onChange={(e) => {
                  const id = Number(e.target.value) || null;
                  setSelectedBlockId(id);
                  const b = blocks.find((x) => x.id === id);
                  setBlockLat(b?.latitude !== null && b?.latitude !== undefined ? String(b.latitude) : '');
                  setBlockLng(b?.longitude !== null && b?.longitude !== undefined ? String(b.longitude) : '');
                  setBlockVerified(b ? Boolean(b.location_verified) : true);
                  if (b?.latitude !== null && b?.latitude !== undefined && b.longitude !== null) {
                    mapRef.current?.setView([b.latitude, b.longitude], 17);
                  }
                }}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
              >
                <option value="">Select block (B1–B25)...</option>
                {blocks.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.block_code} · {b.gender} · Type {b.template_code}{' '}
                    {b.latitude !== null ? (b.location_verified ? '✓ Verified' : '• Pinned') : '— Unpinned'}
                  </option>
                ))}
              </select>

              {selectedBlock && (
                <>
                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span>Click “Pick on Map” or drag marker</span>
                    <button
                      type="button"
                      onClick={() => setPickMode('block')}
                      className="font-semibold text-[#1d4ed8] hover:underline cursor-pointer"
                    >
                      Pick on Map
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Latitude</label>
                      <input
                        type="number"
                        step="any"
                        required
                        value={blockLat}
                        onChange={(e) => setBlockLat(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Longitude</label>
                      <input
                        type="number"
                        step="any"
                        required
                        value={blockLng}
                        onChange={(e) => setBlockLng(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                      />
                    </div>
                  </div>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={blockVerified}
                      onChange={(e) => setBlockVerified(e.target.checked)}
                    />
                    <span className="font-medium text-slate-700">Mark block coordinates as verified</span>
                  </label>
                  <div className="flex gap-2">
                    <button
                      type="submit"
                      className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#1d4ed8] px-3 py-2 font-semibold text-white hover:bg-[#1e40af] cursor-pointer"
                    >
                      <Save className="h-3.5 w-3.5" /> Save Block Pin
                    </button>
                    {selectedBlock.latitude !== null && (
                      <button
                        type="button"
                        onClick={handleClearBlockCoords}
                        title="Clear coordinates"
                        className="rounded-lg border border-rose-200 px-2.5 py-2 text-rose-700 hover:bg-rose-50 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </>
              )}
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
