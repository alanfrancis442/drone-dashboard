from fastapi import FastAPI
from fastapi.responses import StreamingResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi import HTTPException
import cv2
import socket
from concurrent.futures import ThreadPoolExecutor
from ultralytics import YOLO
import uvicorn
import time
import logging
from urllib.request import Request, urlopen
from urllib.error import URLError, HTTPError
import numpy as np
from threading import Lock

logging.basicConfig(level=logging.INFO, format="[%(levelname)s] %(message)s")
logger = logging.getLogger("litewing-api")

app = FastAPI(title="LiteWing Ground Station API")
print("[INFO] Starting LiteWing Ground Station API...")

# Allow the React frontend to communicate with this backend
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173",
        "http://127.0.0.1:4173",
    ],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

# --- CONFIGURATION ---
DEFAULT_NETWORK_PREFIX = "192.168.4."
CAMERA_PORT = 81
STREAM_PATH = "/stream"
STREAM_CANDIDATE_PATHS = ["/stream", "/mjpeg/1", "/"]
PERSON_CLASS_ID = 0
SCAN_MIN_INTERVAL_SECONDS = 5

# Load Model Once
print("[INFO] Loading YOLOv8 model into memory...")
model = YOLO('yolov8n.pt')
print("[SUCCESS] YOLOv8 model loaded.")
camera_ip = None
last_scan_started_at = 0.0
scan_lock = Lock()
latest_detection = {
    "people_count": 0,
    "last_inference_at": None,
    "camera_ip": None,
}


def is_private_ipv4(ip: str) -> bool:
    return ip.startswith("10.") or ip.startswith("192.168.") or ip.startswith("172.")


def to_prefix(ip: str) -> str:
    parts = ip.split(".")
    if len(parts) != 4:
        return ""
    return f"{parts[0]}.{parts[1]}.{parts[2]}."


def get_local_network_prefixes() -> list[str]:
    """Collect candidate /24 prefixes from local network interfaces."""
    prefixes: list[str] = []

    # Best-effort: active route interface IP
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            ip = s.getsockname()[0]
            if is_private_ipv4(ip):
                prefixes.append(to_prefix(ip))
    except OSError:
        pass

    # Additional local interface addresses
    try:
        infos = socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)
        for info in infos:
            ip = info[4][0]
            if is_private_ipv4(ip):
                prefixes.append(to_prefix(ip))
    except socket.gaierror:
        pass

    prefixes.append(DEFAULT_NETWORK_PREFIX)

    # De-duplicate while preserving order
    seen = set()
    ordered: list[str] = []
    for p in prefixes:
        if p and p not in seen:
            seen.add(p)
            ordered.append(p)
    return ordered


def get_arp_candidates(prefixes: list[str]) -> list[str]:
    """Read Linux ARP table and return IPs that match candidate prefixes."""
    matches: list[str] = []
    try:
        with open("/proc/net/arp", "r", encoding="utf-8") as arp_file:
            lines = arp_file.readlines()[1:]  # skip header
        for line in lines:
            parts = line.split()
            if len(parts) < 1:
                continue
            ip = parts[0]
            if any(ip.startswith(prefix) for prefix in prefixes):
                matches.append(ip)
    except OSError:
        pass
    return matches


def build_scan_candidates(prefixes: list[str]) -> list[str]:
    candidates: list[str] = []

    # Prioritize last known camera IP
    if camera_ip:
        candidates.append(camera_ip)

    # Prioritize IPs seen on ARP table
    candidates.extend(get_arp_candidates(prefixes))

    # Full /24 host scan per prefix
    for prefix in prefixes:
        for host in range(2, 255):
            candidates.append(f"{prefix}{host}")

    # De-duplicate while preserving order
    seen = set()
    ordered: list[str] = []
    for ip in candidates:
        if ip not in seen:
            seen.add(ip)
            ordered.append(ip)
    return ordered

def check_ip(ip):
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.settimeout(0.25)
            s.connect((ip, CAMERA_PORT))
            return ip
    except:
        return None


def has_camera_stream(ip: str) -> bool:
    """Verify that the host on port 81 exposes an MJPEG-like camera stream."""
    for path in STREAM_CANDIDATE_PATHS:
        url = f"http://{ip}:{CAMERA_PORT}{path}"
        try:
            req = Request(url, method="GET")
            with urlopen(req, timeout=1.2) as resp:
                ctype = (resp.headers.get("Content-Type") or "").lower()
                if "multipart" in ctype or "image" in ctype or "mjpeg" in ctype:
                    logger.info("Validated camera stream at %s", url)
                    return True
        except (URLError, HTTPError, TimeoutError, ValueError):
            continue
    return False

def find_camera(timeout_seconds=15):
    """Scans local private subnets for ESP32-CAM with a timeout."""
    global camera_ip, last_scan_started_at

    if camera_ip:
        return camera_ip

    now = time.time()
    if now - last_scan_started_at < SCAN_MIN_INTERVAL_SECONDS:
        return None

    if not scan_lock.acquire(blocking=False):
        return None

    last_scan_started_at = now

    try:
        if camera_ip:
            return camera_ip

        prefixes = get_local_network_prefixes()
        candidates = build_scan_candidates(prefixes)

        logger.info("Scanning for ESP32-CAM on candidate networks: %s", ", ".join(prefixes))
        logger.info("Prepared %d candidate IPs (port %d)", len(candidates), CAMERA_PORT)

        start_time = time.time()

        while time.time() - start_time < timeout_seconds:
            with ThreadPoolExecutor(max_workers=64) as executor:
                results = list(executor.map(check_ip, candidates))

            for ip in results:
                if ip and has_camera_stream(ip):
                    print(f"[SUCCESS] Camera found at IP: {ip}")
                    camera_ip = ip
                    return ip

            remaining = max(0, int(timeout_seconds - (time.time() - start_time)))
            print(f"[WARN] Camera not found yet. Retrying... ({remaining}s remaining)")
            time.sleep(1)

        print(f"[ERROR] Timeout! Could not find ESP32-CAM after {timeout_seconds} seconds.")
        return None
    finally:
        scan_lock.release()

def generate_frames():
    """Fetches MJPEG stream, runs YOLO, and yields processed JPEG frames."""
    global camera_ip, latest_detection

    reconnect_failures = 0

    while True:
        if not camera_ip:
            camera_ip = find_camera(timeout_seconds=8)
            if not camera_ip:
                time.sleep(0.5)
                continue

        stream_url = f"http://{camera_ip}:{CAMERA_PORT}{STREAM_PATH}"
        for path in STREAM_CANDIDATE_PATHS:
            candidate = f"http://{camera_ip}:{CAMERA_PORT}{path}"
            try:
                req = Request(candidate, method="GET")
                with urlopen(req, timeout=1.2) as resp:
                    ctype = (resp.headers.get("Content-Type") or "").lower()
                    if "multipart" in ctype or "image" in ctype or "mjpeg" in ctype:
                        stream_url = candidate
                        break
            except (URLError, HTTPError, TimeoutError, ValueError):
                continue

        print(f"[INFO] Connecting to video stream at: {stream_url}")

        try:
            req = Request(stream_url, method="GET")
            with urlopen(req, timeout=20) as stream:
                reconnect_failures = 0
                print("[SUCCESS] Video stream connected! Processing frames...")
                frame_count = 0
                read_timeouts = 0
                byte_buffer = b""

                while True:
                    try:
                        chunk = stream.read(4096)
                    except (TimeoutError, socket.timeout):
                        read_timeouts += 1
                        if read_timeouts >= 12:
                            logger.warning("Video stream stalled (timeout). Reconnecting...")
                            break
                        continue

                    if not chunk:
                        logger.warning("Video stream ended unexpectedly. Reconnecting...")
                        break

                    read_timeouts = 0
                    byte_buffer += chunk
                    start = byte_buffer.find(b"\xff\xd8")
                    end = byte_buffer.find(b"\xff\xd9")

                    if start == -1 or end == -1 or end <= start:
                        if len(byte_buffer) > 2_000_000:
                            byte_buffer = byte_buffer[-512_000:]
                        continue

                    jpg = byte_buffer[start:end + 2]
                    byte_buffer = byte_buffer[end + 2:]

                    frame = cv2.imdecode(np.frombuffer(jpg, dtype=np.uint8), cv2.IMREAD_COLOR)
                    if frame is None:
                        continue

                    frame_count += 1
                    if frame_count % 30 == 0:
                        print(f"[INFO] Stream Active: Processed {frame_count} frames.")

                    # Person-only inference (COCO class 0)
                    results = model.predict(
                        source=frame,
                        conf=0.5,
                        classes=[PERSON_CLASS_ID],
                        verbose=False,
                    )
                    result = results[0]

                    people_count = 0
                    if result.boxes is not None and result.boxes.cls is not None:
                        people_count = len(result.boxes.cls)

                    latest_detection = {
                        "people_count": int(people_count),
                        "last_inference_at": int(time.time()),
                        "camera_ip": camera_ip,
                    }

                    annotated_frame = result.plot()
                    ret, buffer = cv2.imencode('.jpg', annotated_frame)
                    if not ret:
                        continue

                    frame_bytes = buffer.tobytes()
                    yield (b'--frame\r\n'
                           b'Content-Type: image/jpeg\r\n'
                           b'Cache-Control: no-cache\r\n\r\n' + frame_bytes + b'\r\n')
        except Exception as ex:
            reconnect_failures += 1
            logger.warning("Failed while reading/processing stream: %s", ex)
            if reconnect_failures >= 3:
                camera_ip = None
                reconnect_failures = 0

        time.sleep(0.4)

@app.get("/video_feed")
def video_feed():
    """Endpoint for the React app to fetch the live video stream."""
    global camera_ip
    print("\n[INFO] Client requested /video_feed endpoint")
    
    if not camera_ip:
        camera_ip = find_camera(timeout_seconds=60)
        
    if not camera_ip:
        print("[ERROR] Aborting request: Camera scan timed out.")
        raise HTTPException(status_code=504, detail="Camera not found or timed out.")
        
    return StreamingResponse(
        generate_frames(),
        media_type="multipart/x-mixed-replace; boundary=frame",
        headers={
            "Cache-Control": "no-cache, no-store, must-revalidate",
            "Pragma": "no-cache",
            "Expires": "0",
        },
    )


@app.get("/detections")
def get_detections():
    """Returns latest person-detection stats inferred from the stream."""
    return {
        "connected": bool(camera_ip),
        **latest_detection,
    }

@app.get("/status")
def get_status():
    """Endpoint to check connection status for the UI dashboard."""
    global camera_ip
    if not camera_ip:
        camera_ip = find_camera(timeout_seconds=3)

    prefixes = get_local_network_prefixes()
    network_hint = f"{prefixes[0]}0/24" if prefixes else "unknown"
    
    return {
        "connected": bool(camera_ip),
        "camera_ip": camera_ip,
        "drone_network": network_hint
    }

if __name__ == "__main__":
    logger.info("Starting LiteWing Ground Station API server on port 8000...")
    uvicorn.run(app, host="0.0.0.0", port=8000)