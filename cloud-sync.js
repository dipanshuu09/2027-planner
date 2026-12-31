/* 2027 Planner — Per-User Auth & Auto Cloud Sync (Firebase Modular SDK) */
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  onSnapshot
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";

// 1. Replace with your own firebaseConfig from Firebase Console (Step 1)
const firebaseConfig = {
  apiKey:  "AIzaSyAumvSdHVCqTQIEjdxW2YnMnaVSn5qpamk",
  authDomain: "planner-2027-sync.firebaseapp.com",
  projectId: "planner-2027-sync",
  storageBucket: "planner-2027-sync.firebasestorage.app",
  messagingSenderId:  "807259187637",
  appId:  "1:807259187637:web:6b21d2ebc39af9ae1d51fc",
};

// 2. Match the exact localStorage key verified in Step 5
const STORAGE_KEY = "planner2027_care_v3";
const META_KEY = "planner2027_cloud_meta_v1";
const MAX_CLOUD_BYTES = 900000; // stay safely under Firestore's 1 MiB doc limit
const MAX_INLINE_IMG_CHARS = 25000;

const deviceId = (() => {
  try {
    let id = localStorage.getItem("planner2027_device_id");
    if (!id) {
      id = "dev_" + Math.random().toString(36).slice(2) + Date.now().toString(36);
      localStorage.setItem("planner2027_device_id", id);
    }
    return id;
  } catch {
    return "dev_ephemeral_" + Math.random().toString(36).slice(2);
  }
})();

const safeGet = (k) => {
  try { return localStorage.getItem(k); } catch { return null; }
};
const safeSet = (k, v) => {
  try { origSetItem.call(localStorage, k, v); return true; } catch { return false; }
};
const safeRemove = (k) => {
  try { localStorage.removeItem(k); } catch { /* ignore */ }
};

const origSetItem = (typeof Storage !== "undefined") ? Storage.prototype.setItem : () => {};

function readMeta() {
  try { return JSON.parse(safeGet(META_KEY) || "{}"); } catch { return {}; }
}
function writeMeta(patch) {
  const next = Object.assign({}, readMeta(), patch);
  safeSet(META_KEY, JSON.stringify(next));
  return next;
}

// Keep large Visionboard data-URL images local so Firestore never hits 1 MiB
function stripLargeImages(node, stats) {
  if (typeof node === "string") {
    if (node.startsWith("data:image/") && node.length > MAX_INLINE_IMG_CHARS) {
      stats.skipped += 1;
      return null;
    }
    return node;
  }
  if (Array.isArray(node)) return node.map((item) => stripLargeImages(item, stats));
  if (node && typeof node === "object") {
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      out[k] = stripLargeImages(v, stats);
    }
    return out;
  }
  return node;
}

// Restore local photos when cloud sends null placeholder for an existing item ID
function mergePreservingLocalImages(remote, local) {
  if (!local || typeof local !== "object" || !remote || typeof remote !== "object") return remote;
  if (Array.isArray(remote) && Array.isArray(local)) {
    const byId = new Map();
    for (const li of local) {
      if (li && typeof li === "object" && li.id != null) byId.set(String(li.id), li);
    }
    return remote.map((ri, idx) => {
      if (ri && typeof ri === "object") {
        const match = (ri.id != null && byId.has(String(ri.id))) ? byId.get(String(ri.id)) : local[idx];
        return mergePreservingLocalImages(ri, match);
      }
      return ri;
    });
  }
  const out = {};
  for (const [k, rv] of Object.entries(remote)) {
    const lv = local[k];
    if (rv === null && typeof lv === "string" && lv.startsWith("data:image/")) {
      out[k] = lv;
    } else if (rv && typeof rv === "object" && lv && typeof lv === "object") {
      out[k] = mergePreservingLocalImages(rv, lv);
    } else {
      out[k] = rv;
    }
  }
  return out;
}

// Inject compact floating Sync widget styles
const style = document.createElement("style");
style.textContent = `
  .p27-sync-wrap{position:fixed;right:14px;bottom:14px;z-index:99999;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:13px;color:#f4f7ff}
  @media(max-width:768px){.p27-sync-wrap{bottom:74px;right:10px}}
  .p27-sync-pill{display:flex;align-items:center;gap:6px;padding:8px 12px;border-radius:999px;border:1px solid rgba(255,255,255,.22);background:rgba(22,33,62,.88);backdrop-filter:blur(10px);color:#fff;cursor:pointer;box-shadow:0 6px 20px rgba(0,0,0,.35);font-weight:600}
  .p27-sync-dot{width:8px;height:8px;border-radius:50%;background:#94a3b8;flex-shrink:0}
  .p27-sync-dot.ok{background:#34d399}
  .p27-sync-dot.busy{background:#fbbf24}
  .p27-sync-dot.err{background:#fb7185}
  .p27-sync-panel{position:absolute;right:0;bottom:44px;width:270px;padding:14px;border-radius:14px;border:1px solid rgba(255,255,255,.2);background:rgba(15,23,42,.95);backdrop-filter:blur(14px);box-shadow:0 12px 32px rgba(0,0,0,.45);display:none}
  .p27-sync-panel.open{display:block}
  .p27-sync-title{font-weight:700;font-size:14px;margin-bottom:4px}
  .p27-sync-msg{font-size:12px;color:#cbd5e1;margin-bottom:10px;line-height:1.35;word-break:break-word}
  .p27-sync-input{width:100%;box-sizing:border-box;padding:8px 10px;margin-bottom:8px;border-radius:8px;border:1px solid rgba(255,255,255,.22);background:rgba(255,255,255,.08);color:#fff;font-size:13px}
  .p27-sync-row{display:flex;gap:6px;margin-bottom:8px}
  .p27-sync-btn{flex:1;padding:8px 10px;border-radius:8px;border:none;font-size:12px;font-weight:600;cursor:pointer;color:#fff;background:#334155}
  .p27-sync-btn.primary{background:#e11d48}
  .p27-sync-btn.google{width:100%;margin-bottom:8px;background:#2563eb}
  .p27-sync-btn.danger{background:#7f1d1d}
  .p27-sync-btn:disabled{opacity:.55;cursor:not-allowed}
`;
document.head.appendChild(style);

const wrap = document.createElement("div");
wrap.className = "p27-sync-wrap";
wrap.innerHTML = `
  <div class="p27-sync-panel" id="p27SyncPanel">
    <div class="p27-sync-title">Cloud Sync</div>
    <div class="p27-sync-msg" id="p27SyncMsg">Sign in to sync across phone and laptop.</div>
    <div id="p27AuthForms">
      <button type="button" class="p27-sync-btn google" id="p27BtnGoogle">Continue with Google</button>
      <input class="p27-sync-input" id="p27Email" type="email" placeholder="Email address" autocomplete="email" />
      <input class="p27-sync-input" id="p27Pass" type="password" placeholder="Password (6+ chars)" autocomplete="current-password" />
      <div class="p27-sync-row">
        <button type="button" class="p27-sync-btn primary" id="p27BtnSignIn">Sign In</button>
        <button type="button" class="p27-sync-btn" id="p27BtnSignUp">Create Account</button>
      </div>
    </div>
    <div id="p27SignedInBox" style="display:none">
      <div class="p27-sync-msg" id="p27UserEmail"></div>
      <div class="p27-sync-row">
        <button type="button" class="p27-sync-btn primary" id="p27BtnSyncNow">Sync Now</button>
        <button type="button" class="p27-sync-btn" id="p27BtnRefresh" style="display:none">Refresh</button>
      </div>
      <div class="p27-sync-row">
        <button type="button" class="p27-sync-btn" id="p27BtnSignOut">Sign Out</button>
        <button type="button" class="p27-sync-btn danger" id="p27BtnSignOutClear">Sign Out & Clear</button>
      </div>
    </div>
  </div>
  <button type="button" class="p27-sync-pill" id="p27SyncToggle">
    <span class="p27-sync-dot" id="p27SyncDot"></span>
    <span id="p27SyncLabel">Cloud Sync</span>
  </button>
`;
document.body.appendChild(wrap);

const elPanel = document.getElementById("p27SyncPanel");
const elDot = document.getElementById("p27SyncDot");
const elLabel = document.getElementById("p27SyncLabel");
const elMsg = document.getElementById("p27SyncMsg");
const elAuthForms = document.getElementById("p27AuthForms");
const elSignedInBox = document.getElementById("p27SignedInBox");
const elUserEmail = document.getElementById("p27UserEmail");
const elBtnRefresh = document.getElementById("p27BtnRefresh");
const elEmail = document.getElementById("p27Email");
const elPass = document.getElementById("p27Pass");

function setStatus(kind, pillText, detailText) {
  elDot.className = "p27-sync-dot" + (kind ? " " + kind : "");
  elLabel.textContent = pillText;
  if (detailText) elMsg.textContent = detailText;
}

elPanel.addEventListener("click", (e) => e.stopPropagation());
document.getElementById("p27SyncToggle").addEventListener("click", () => {
  elPanel.classList.toggle("open");
});

const isConfigured = firebaseConfig.apiKey && !firebaseConfig.apiKey.startsWith("AIzaSyAumvSdHVCqTQIEjdxW2YnMnaVSn5qpamk");
if (!isConfigured) {
  setStatus("err", "Setup needed", "Paste your firebaseConfig in cloud-sync.js (Step 6).");
} else {
  const app = initializeApp(firebaseConfig);
  const auth = getAuth(app);
  const db = getFirestore(app);
  const googleProvider = new GoogleAuthProvider();

  let currentUser = null;
  let unsubscribeSnap = null;
  let pushTimer = null;
  let applyingRemote = false;
  let pendingReload = false;
  let pendingRemoteData = null;

  const userDocRef = (uid) => doc(db, "users", uid, "planner", "state");

  function applyRemoteAndReload(remotePayloadStr, cloudUpdatedAtMs, uid, allowMergeLocalImgs) {
    applyingRemote = true;
    try {
      let finalStr = remotePayloadStr;
      if (allowMergeLocalImgs) {
        const localStr = safeGet(STORAGE_KEY);
        if (localStr) {
          const merged = mergePreservingLocalImages(JSON.parse(remotePayloadStr), JSON.parse(localStr));
          finalStr = JSON.stringify(merged);
        }
      }
      safeSet(STORAGE_KEY, finalStr);
      writeMeta({
        lastOwnerUid: uid,
        lastSyncedUpdatedAt: cloudUpdatedAtMs,
        localUpdatedAt: cloudUpdatedAtMs,
        localDirty: false
      });
      location.reload();
    } catch {
      setStatus("err", "Sync error", "Could not apply cloud update locally.");
    } finally {
      applyingRemote = false;
    }
  }

  async function pushToCloud(force = false) {
    if (!currentUser) return;
    const rawStr = safeGet(STORAGE_KEY);
    if (!rawStr) {
      if (force) setStatus("ok", "Synced", "No local entries yet to upload.");
      return;
    }
    let parsed;
    try { parsed = JSON.parse(rawStr); } catch {
      setStatus("err", "Bad local JSON", "Local planner data could not be parsed.");
      return;
    }
    const stats = { skipped: 0 };
    const cleanPayload = JSON.stringify(stripLargeImages(parsed, stats));
    const byteSize = new Blob([cleanPayload]).size;
    if (byteSize > MAX_CLOUD_BYTES) {
      setStatus("err", "Too large", "Data exceeds 900 KB cloud limit. Export JSON backup.");
      return;
    }

    const updatedAtMs = Math.max(Date.now(), (readMeta().localUpdatedAt || 0));
    setStatus("busy", "Syncing…", "Uploading changes to your private cloud slot.");
    try {
      await setDoc(userDocRef(currentUser.uid), {
        payload: cleanPayload,
        updatedAtMs,
        deviceId
      });
      writeMeta({
        lastOwnerUid: currentUser.uid,
        lastSyncedUpdatedAt: updatedAtMs,
        localUpdatedAt: updatedAtMs,
        localDirty: false
      });
      const note = stats.skipped > 0
        ? `Synced (${stats.skipped} large photo(s) kept local on this device).`
        : "All changes synced privately across devices.";
      setStatus("ok", "Synced", note);
    } catch {
      setStatus("err", navigator.onLine ? "Sync failed" : "Offline",
        navigator.onLine ? "Could not reach Firestore. Check rules & login." : "Offline — changes saved locally and will retry.");
    }
  }

  function schedulePush() {
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => { pushToCloud(false); }, 1200);
  }

  // Watch writes made by the planner to STORAGE_KEY (no edits needed inside planner logic)
  Storage.prototype.setItem = function (key, value) {
    origSetItem.call(this, key, value);
    if (!applyingRemote && this === window.localStorage && key === STORAGE_KEY) {
      writeMeta({ localUpdatedAt: Date.now(), localDirty: true });
      if (currentUser) schedulePush();
    }
  };

  window.addEventListener("online", () => {
    if (currentUser && readMeta().localDirty) pushToCloud(false);
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden && currentUser && readMeta().localDirty) {
      clearTimeout(pushTimer);
      pushToCloud(false);
    } else if (!document.hidden && pendingReload && pendingRemoteData && currentUser) {
      applyRemoteAndReload(
        pendingRemoteData.payload,
        pendingRemoteData.updatedAtMs,
        currentUser.uid,
        true
      );
    }
  });

  onAuthStateChanged(auth, async (user) => {
    if (unsubscribeSnap) { unsubscribeSnap(); unsubscribeSnap = null; }
    pendingRemoteData = null;
    pendingReload = false;
    elBtnRefresh.style.display = "none";

    currentUser = user;
    if (!user) {
      elAuthForms.style.display = "block";
      elSignedInBox.style.display = "none";
      elUserEmail.textContent = "";
      setStatus("", "Cloud Sync", "Sign in to sync across phone and laptop.");
      return;
    }

    elAuthForms.style.display = "none";
    elSignedInBox.style.display = "block";
    elUserEmail.textContent = "Signed in as: " + (user.email || "Google User");
    setStatus("busy", "Checking…", "Comparing this device with your cloud copy.");

    const meta = readMeta();
    const isDifferentUser = Boolean(meta.lastOwnerUid && meta.lastOwnerUid !== user.uid);
    const ref = userDocRef(user.uid);

    try {
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        if (isDifferentUser) {
          // Never upload previous account's data into a different user's account
          safeRemove(STORAGE_KEY);
          writeMeta({ lastOwnerUid: user.uid, lastSyncedUpdatedAt: 0, localUpdatedAt: 0, localDirty: false });
          location.reload();
          return;
        }
        writeMeta({ lastOwnerUid: user.uid });
        await pushToCloud(true);
      } else {
        const data = snap.data();
        const cloudMs = Number(data.updatedAtMs || 0);
        const lastSynced = Number(meta.lastSyncedUpdatedAt || 0);
        const hasLocal = Boolean(safeGet(STORAGE_KEY));

        if (isDifferentUser || (!hasLocal && cloudMs > 0)) {
          applyRemoteAndReload(data.payload, cloudMs, user.uid, false);
          return;
        }
        if (meta.localDirty && Number(meta.localUpdatedAt || 0) > cloudMs) {
          await pushToCloud(true);
        } else if (cloudMs > lastSynced) {
          applyRemoteAndReload(data.payload, cloudMs, user.uid, true);
          return;
        } else {
          writeMeta({ lastOwnerUid: user.uid, lastSyncedUpdatedAt: cloudMs });
          setStatus("ok", "Synced", "Phone and laptop are up to date.");
        }
      }
    } catch {
      setStatus("err", "Sync error", "Could not load cloud data. Check Firestore rules.");
    }

    // Listen for live updates saved from another device
    unsubscribeSnap = onSnapshot(ref, (snap) => {
      if (!snap.exists() || snap.metadata.hasPendingWrites) return;
      const data = snap.data();
      const cloudMs = Number(data.updatedAtMs || 0);
      const lastSynced = Number(readMeta().lastSyncedUpdatedAt || 0);
      if (data.deviceId === deviceId || cloudMs <= lastSynced) return;

      pendingRemoteData = { payload: data.payload, updatedAtMs: cloudMs };
      if (document.hidden) {
        pendingReload = true;
      } else {
        elBtnRefresh.style.display = "block";
        setStatus("busy", "Update ready", "New changes arrived from another device. Tap Refresh.");
      }
    });
  });

  function showAuthError(err) {
    const code = err && err.code ? err.code : "";
    if (code === "auth/popup-blocked") {
      setStatus("err", "Popup blocked", "Allow popups for this site or use Email & Password.");
    } else if (code === "auth/unauthorized-domain") {
      setStatus("err", "Domain blocked", "Add dipanshuu09.github.io in Firebase Authorized Domains.");
    } else if (code === "auth/invalid-credential" || code === "auth/wrong-password") {
      setStatus("err", "Wrong login", "Check your email and password and try again.");
    } else if (code === "auth/email-already-in-use") {
      setStatus("err", "Already exists", "Account exists — click Sign In instead.");
    } else if (code === "auth/weak-password") {
      setStatus("err", "Weak password", "Use at least 6 characters for your password.");
    } else {
      setStatus("err", "Login failed", (err && err.message) ? err.message : "Could not sign in.");
    }
  }

  document.getElementById("p27BtnGoogle").addEventListener("click", async () => {
    try { await signInWithPopup(auth, googleProvider); } catch (err) { showAuthError(err); }
  });
  document.getElementById("p27BtnSignIn").addEventListener("click", async () => {
    try { await signInWithEmailAndPassword(auth, elEmail.value.trim(), elPass.value); } catch (err) { showAuthError(err); }
  });
  document.getElementById("p27BtnSignUp").addEventListener("click", async () => {
    try { await createUserWithEmailAndPassword(auth, elEmail.value.trim(), elPass.value); } catch (err) { showAuthError(err); }
  });
  document.getElementById("p27BtnSyncNow").addEventListener("click", () => pushToCloud(true));
  elBtnRefresh.addEventListener("click", () => {
    if (pendingRemoteData && currentUser) {
      applyRemoteAndReload(pendingRemoteData.payload, pendingRemoteData.updatedAtMs, currentUser.uid, true);
    }
  });
  document.getElementById("p27BtnSignOut").addEventListener("click", async () => {
    if (readMeta().localDirty) await pushToCloud(false);
    await signOut(auth);
  });
  document.getElementById("p27BtnSignOutClear").addEventListener("click", async () => {
    if (readMeta().localDirty) await pushToCloud(false);
    safeRemove(STORAGE_KEY);
    safeRemove(META_KEY);
    await signOut(auth);
    location.reload();
  });
}
