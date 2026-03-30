import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Battery,
  Camera,
  Clock,
  LifeBuoy,
  MapPin,
  Navigation,
  Radio,
  Target,
  Wifi,
} from 'lucide-react';

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? '/api';
const STATUS_ENDPOINT = `${API_BASE}/status`;
const VIDEO_FEED_ENDPOINT = `${API_BASE}/video_feed`;
const DETECTIONS_ENDPOINT = `${API_BASE}/detections`;

type StatusPayload = {
  connected: boolean;
  camera_ip: string | null;
  drone_network: string | null;
};

export default function App() {
  const [status, setStatus] = useState<StatusPayload>({ connected: false, camera_ip: null, drone_network: null });
  const [streamVersion, setStreamVersion] = useState(0);
  const [useDirectStreamFallback, setUseDirectStreamFallback] = useState(false);
  const [isVideoLoaded, setIsVideoLoaded] = useState(false);
  const [peopleCount, setPeopleCount] = useState(0);

  const [telemetry] = useState({
    alt: '12.4m',
    spd: '5.2m/s',
    bat: '84%',
    dist: '142m',
    lat: '10.0158° N',
    lon: '76.5490° E',
  });

  const [baseAlerts] = useState([
    { id: 2, time: '10:40:12', msg: 'Drone connected to GCS', type: 'info' },
  ]);

  useEffect(() => {
    const pollStatus = async () => {
      try {
        const response = await fetch(STATUS_ENDPOINT);
        const data = await response.json();
        setStatus(data);
      } catch {
        setStatus({ connected: false, camera_ip: null, drone_network: null });
      }
    };

    pollStatus();
    const interval = setInterval(pollStatus, 3000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    const pollDetections = async () => {
      try {
        const response = await fetch(DETECTIONS_ENDPOINT);
        const data = await response.json();
        setPeopleCount(Number(data.people_count ?? 0));
      } catch {
        setPeopleCount(0);
      }
    };

    pollDetections();
    const interval = setInterval(pollDetections, 2000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    setUseDirectStreamFallback(false);
    setIsVideoLoaded(false);
    setStreamVersion((v) => v + 1);
  }, [status.connected, status.camera_ip]);

  const backendVideoSrc = `${VIDEO_FEED_ENDPOINT}?v=${streamVersion}`;
  const directVideoSrc = status.camera_ip ? `http://${status.camera_ip}:81/stream` : null;
  const activeVideoSrc = useDirectStreamFallback && directVideoSrc ? directVideoSrc : backendVideoSrc;

  useEffect(() => {
    if (!status.connected || isVideoLoaded || useDirectStreamFallback || !directVideoSrc) {
      return;
    }

    const timer = setTimeout(() => {
      setUseDirectStreamFallback(true);
    }, 4000);

    return () => clearTimeout(timer);
  }, [status.connected, isVideoLoaded, useDirectStreamFallback, directVideoSrc]);

  const liveAlerts = useMemo(() => {
    if (peopleCount <= 0) return baseAlerts;
    return [
      {
        id: 1,
        time: new Date().toLocaleTimeString(),
        msg: `YOLO: ${peopleCount} person${peopleCount > 1 ? 's' : ''} detected`,
        type: 'critical',
      },
      ...baseAlerts,
    ];
  }, [peopleCount, baseAlerts]);

  return (
    // Fixed full-screen layout prevents accidental scrolling during critical operations
    <div className="h-dvh w-full max-w-full bg-slate-950 text-slate-100 font-sans flex flex-col overflow-hidden">
      
      {/* Top Navigation / Status Bar */}
      <header className="flex-none bg-slate-900 border-b border-slate-800 px-4 md:px-6 py-3 flex flex-wrap items-center justify-between gap-3 shadow-md z-10 min-w-0">
        <div className="flex items-center gap-4 min-w-0">
          <div className="bg-red-500/20 p-2 rounded-lg">
            <LifeBuoy className="text-red-500 h-6 w-6" />
          </div>
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl md:text-2xl font-bold tracking-wide sm:tracking-widest text-white leading-tight truncate">LITEWING <span className="text-red-500">RESCUE</span></h1>
            <p className="text-xs text-slate-400 font-mono tracking-wider">GROUND CONTROL STATION v1.2</p>
          </div>
        </div>
        
        <div className="flex flex-wrap items-center justify-end gap-3 md:gap-6">
          <div className="flex items-center gap-4 bg-slate-800/50 px-4 py-2 rounded-lg border border-slate-700">
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-slate-400" />
              <span className="text-sm font-mono text-slate-200">T+ 00:14:22</span>
            </div>
            <div className="w-px h-4 bg-slate-700"></div>
            <div className="flex items-center gap-2">
              <Battery className="h-4 w-4 text-green-400" />
              <span className="text-sm font-mono text-green-400">{telemetry.bat}</span>
            </div>
          </div>

          <div className={`px-4 py-2 rounded-lg text-sm font-bold flex items-center gap-2 border ${status.connected ? 'bg-green-500/10 text-green-400 border-green-500/20' : 'bg-slate-800 text-slate-500 border-slate-700'}`}>
            <Radio className={`h-4 w-4 ${status.connected ? 'animate-pulse' : ''}`} />
            {status.connected ? 'DATALINK SECURE' : 'SEARCHING FOR DRONE...'}
          </div>
        </div>
      </header>

      {/* Main Workspace */}
      <div className="flex-1 flex flex-col lg:flex-row gap-4 p-4 min-h-0 min-w-0 overflow-hidden">
        
        {/* Left Col: Main Video Feed & HUD */}
        <div className="flex-1 min-w-0 min-h-[360px] xl:min-h-0 bg-black rounded-xl border border-slate-800 relative overflow-hidden shadow-2xl flex flex-col">
          
          {/* Tactical Overlay */}
          <div className="absolute inset-0 pointer-events-none z-10 flex flex-col justify-between p-4">
            <div className="flex flex-wrap justify-between items-start gap-2">
              <div className="bg-black/50 backdrop-blur px-3 py-1.5 rounded text-xs font-mono border border-white/10 text-cyan-400 flex items-center gap-2">
                <Camera className="h-3 w-3" /> CAM: {status.camera_ip ? `${status.camera_ip}:81` : 'OFFLINE'}
              </div>
              {useDirectStreamFallback && (
                <div className="bg-amber-500/10 backdrop-blur px-3 py-1.5 rounded text-xs font-mono border border-amber-500/30 text-amber-300 flex items-center gap-2">
                  DIRECT CAMERA MODE
                </div>
              )}
              <div className="bg-black/50 backdrop-blur px-3 py-1.5 rounded text-xs font-mono border border-white/10 text-red-400 flex items-center gap-2 animate-pulse">
                <Target className="h-3 w-3" /> YOLO INFERENCE ACTIVE
              </div>
            </div>

            {/* Center Crosshairs */}
            <div className="absolute inset-0 flex items-center justify-center opacity-30">
              <div className="w-px h-32 bg-cyan-500 absolute"></div>
              <div className="h-px w-32 bg-cyan-500 absolute"></div>
              <div className="w-64 h-64 border border-cyan-500 rounded-full absolute"></div>
            </div>

            <div className="flex justify-between items-end">
              <div className="bg-black/50 backdrop-blur px-3 py-1.5 rounded text-xs font-mono border border-white/10 text-slate-300">
                REC <span className="text-red-500 inline-block ml-1 animate-pulse">●</span>
              </div>
              <div className="text-right">
                <div className="text-cyan-400 font-mono text-xs opacity-70">PITCH: -2.4°</div>
                <div className="text-cyan-400 font-mono text-xs opacity-70">ROLL: +1.1°</div>
              </div>
            </div>
          </div>
          
          {/* Actual Video Feed */}
          <div className="flex-1 flex items-center justify-center relative">
            {status.connected ? (
              <img 
                src={activeVideoSrc}
                alt="Live Drone Feed" 
                className="w-full h-full object-contain"
                onLoad={() => setIsVideoLoaded(true)}
                onError={() => {
                  if (!useDirectStreamFallback && directVideoSrc) {
                    setUseDirectStreamFallback(true);
                    return;
                  }
                  setIsVideoLoaded(false);
                  setStreamVersion((v) => v + 1);
                }}
              />
            ) : (
              <div className="text-center text-slate-600 flex flex-col items-center">
                <Wifi className="h-16 w-16 mb-4 opacity-20" />
                <p className="text-xl font-medium tracking-wide">NO VIDEO SIGNAL</p>
                <p className="text-sm mt-2 opacity-60">Waiting for {status.drone_network || 'ESP32-CAM'} connection</p>
              </div>
            )}
          </div>
        </div>

        {/* Right Col: Rescue Command Center */}
        <div className="w-full lg:w-[22rem] xl:w-[24rem] min-w-0 shrink-0 flex flex-col gap-4 overflow-y-auto pr-1">
          
          {/* Critical Alerts Panel */}
          <div className="bg-slate-900 rounded-xl border border-red-900/50 overflow-hidden shrink-0">
            <div className="bg-red-500/10 px-4 py-2 border-b border-red-900/50 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-red-500" />
              <h2 className="text-sm font-bold text-red-500 uppercase tracking-wider">Detection Alerts</h2>
            </div>
            <div className="p-2 flex flex-col gap-2">
              {liveAlerts.map(alert => (
                <div key={alert.id} className={`p-3 rounded border text-sm ${alert.type === 'critical' ? 'bg-red-500/10 border-red-500/30 text-red-200' : 'bg-slate-800 border-slate-700 text-slate-300'}`}>
                  <span className="font-mono text-xs opacity-70 block mb-1">{alert.time}</span>
                  {alert.msg}
                </div>
              ))}
            </div>
          </div>

              {/* Telemetry Grid */}
          <div className="bg-slate-900 rounded-xl border border-slate-800 overflow-hidden shrink-0">
            <div className="bg-slate-800/50 px-4 py-2 border-b border-slate-700 flex items-center gap-2">
              <Activity className="h-4 w-4 text-cyan-400" />
              <h2 className="text-sm font-bold text-slate-200 uppercase tracking-wider">Flight Data</h2>
            </div>
            <div className="grid grid-cols-2 gap-px bg-slate-800">
              <div className="bg-slate-900 p-4">
                <p className="text-xs text-slate-500 font-bold mb-1">ALTITUDE</p>
                <p className="text-xl font-mono text-white">{telemetry.alt}</p>
              </div>
              <div className="bg-slate-900 p-4">
                <p className="text-xs text-slate-500 font-bold mb-1">SPEED</p>
                <p className="text-xl font-mono text-white">{telemetry.spd}</p>
              </div>
              <div className="bg-slate-900 p-4">
                <p className="text-xs text-slate-500 font-bold mb-1">DISTANCE</p>
                <p className="text-xl font-mono text-white">{telemetry.dist}</p>
              </div>
              <div className="bg-slate-900 p-4">
                <p className="text-xs text-slate-500 font-bold mb-1">GPS LOCK</p>
                <p className="text-sm font-mono text-cyan-400">{telemetry.lat}<br/>{telemetry.lon}</p>
              </div>
            </div>
          </div>

          {/* Rescue Action Buttons */}
          <div className="bg-slate-900 rounded-xl border border-slate-800 p-4 shrink-0 flex flex-col gap-3">
            <h2 className="text-sm font-bold text-slate-200 uppercase tracking-wider mb-2">Quick Actions</h2>
            
            <button className="w-full bg-cyan-600 hover:bg-cyan-500 text-white py-3 px-4 rounded-lg font-bold tracking-wide flex items-center justify-center gap-2 transition-colors">
              <MapPin className="h-5 w-5" />
              MARK TARGET LOCATION
            </button>
            
            <div className="grid grid-cols-2 gap-3">
              <button className="bg-slate-800 hover:bg-slate-700 border border-slate-700 text-white py-3 px-4 rounded-lg font-bold text-sm flex items-center justify-center gap-2 transition-colors">
                <Camera className="h-4 w-4 text-slate-400" />
                SNAPSHOT
              </button>
              <button className="bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/50 text-amber-500 py-3 px-4 rounded-lg font-bold text-sm flex items-center justify-center gap-2 transition-colors">
                <Navigation className="h-4 w-4" />
                AUTO RTL
              </button>
            </div>
            
            <button className="w-full mt-2 bg-red-600 hover:bg-red-500 text-white py-4 px-4 rounded-lg font-bold tracking-widest flex items-center justify-center gap-2 shadow-[0_0_15px_rgba(220,38,38,0.5)] transition-colors">
              EMERGENCY LAND
            </button>
          </div>

        </div>
      </div>
    </div>
  );
}