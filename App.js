import React, { useState, useEffect, useRef } from 'react';
import { View, Text, TextInput, Button, FlatList, StyleSheet, TouchableOpacity, SafeAreaView, KeyboardAvoidingView, Platform, ScrollView, Modal, Alert, Animated, LayoutAnimation, UIManager, Dimensions, Switch, Keyboard, Image, Linking, StatusBar, ActivityIndicator } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { initializeApp, getApps, getApp } from 'firebase/app';
import { getFirestore, collection, doc, addDoc, setDoc, getDoc, updateDoc, onSnapshot, query, orderBy, limit, serverTimestamp } from 'firebase/firestore';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import * as FileSystem from 'expo-file-system/legacy';
import * as Clipboard from 'expo-clipboard';
import { MaterialCommunityIcons as Icon } from '@expo/vector-icons';

if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

// expo-audio and expo-keep-awake are required lazily and guarded, the same
// way expo-notifications is below, so a build without the native modules
// (or the web bundle) can never crash on import.
let ExpoAudio = null;
try { ExpoAudio = require('expo-audio'); } catch (e) { ExpoAudio = null; }
let KeepAwake = null;
try { KeepAwake = require('expo-keep-awake'); } catch (e) { KeepAwake = null; }

const BRAND_NAME = 'Naveed Tareen AI Team';
const APP_VERSION = '7.0.0';
const BASE_TITLE = 'Naveed Tareen AI Team — AI Hub';
const DRAWER_WIDTH = Math.min(320, Dimensions.get('window').width * 0.85);

const INITIAL_USER = { id: 'user_1', name: 'Naveed' };

// ---------------------------------------------------------------------------
// Per-member identity — LOCKED (v7 blueprint 4.1). Every known agent has a
// bundled portrait, a locked colour and a locked voice id. A member doc in
// Firestore can override the portrait with photoData (a real photo the
// member picked); the bundled portrait wins over initials, photoData wins
// over the bundled portrait.
// ---------------------------------------------------------------------------
const AGENT_PORTRAITS = {
  kyro: require('./assets/avatars/kyro.png'),
  gulldana: require('./assets/avatars/gulldana.png'),
  zal: require('./assets/avatars/zal.png'),
  spin: require('./assets/avatars/spin.png'),
};
const MEMBER_IDENTITY = {
  kyro: { color: '#C9A227', voiceId: 'edge-male-1' },
  gulldana: { color: '#7a1f6d', voiceId: 'edge-female-1' },
  zal: { color: '#1f7a8c', voiceId: 'edge-female-2' },
  spin: { color: '#20603c', voiceId: 'edge-male-2' },
};
const BOSS_COLOR = '#0A2A4A';
// Rotation for agents added later from inside the app (blueprint 4.1).
const FALLBACK_COLORS = ['#8c3b1f', '#3b4a8c', '#5d4037', '#00695c', '#b7791f'];

// Desk channels — the shared room is split into desks. Every message doc
// carries a `channel` field; older docs without one count as 'general'.
// Each desk has its own locked accent colour and vector icon (blueprint 4.5).
const CHANNELS = [
  { key: 'general', label: 'General', color: '#C9A227', icon: 'chat' },
  { key: 'report', label: 'Report Desk', color: '#0A2A4A', icon: 'clipboard-list' },
  { key: 'task', label: 'Task Desk', color: '#20603c', icon: 'checkbox-marked-outline' },
  { key: 'media', label: 'Media Desk', color: '#7a1f6d', icon: 'image' },
];
function channelDef(key) {
  return CHANNELS.find(c => c.key === key) || CHANNELS[0];
}

// Meeting styles — every meeting picks one; each has its own dashboard
// colours and icon (blueprint 4.6).
const MEETING_STYLES = {
  muster: { key: 'muster', label: '08 Muster', color: '#9E1B30', accent: '#C9A227', icon: 'bullhorn' },
  board: { key: 'board', label: 'Board Room', color: '#0A2A4A', accent: '#C9A227', icon: 'briefcase' },
  report: { key: 'report', label: 'Report Meeting', color: '#0A2A4A', accent: '#ffffff', icon: 'clipboard-text' },
  khulasa: { key: 'khulasa', label: 'Khulasa / Planning', color: '#1f7a8c', accent: '#20603c', icon: 'lightbulb-on-outline' },
};
function meetingStyleDef(key) {
  return MEETING_STYLES[key] || MEETING_STYLES.board;
}

const MUSTER_TEXT = '08 — Muster! Sab hazir hon.';
const REACTION_EMOJIS = ['❤️', '👍', '✅'];

// File tiers (blueprint 4.3) — Firestore document limit is 1 MiB, base64
// inflates data by ~33%, so a single doc safely holds 700 KB raw. Bigger
// files are split into 600 KB raw chunks (600000 is divisible by 3, so a
// base64 string sliced every 800000 chars stays valid chunk-by-chunk).
const TIER1_MAX_RAW = 700 * 1024;
const TIER2_MAX_RAW = 5 * 1024 * 1024;
const CHUNK_B64_LEN = 800000;

// Voice notes (blueprint 4.4) — low-bitrate AAC so 2 minutes stays a
// tier-1 message.
const MAX_VOICE_SECONDS = 120;
const VOICE_RECORDING_OPTIONS = ExpoAudio ? {
  ...(ExpoAudio.RecordingPresets ? ExpoAudio.RecordingPresets.LOW_QUALITY : {}),
  extension: '.m4a',
  sampleRate: 22050,
  numberOfChannels: 1,
  bitRate: 32000,
  web: { mimeType: 'audio/webm', bitsPerSecond: 32000 },
} : null;

// ---------------------------------------------------------------------------
// Shared group room — Firebase / Firestore ONLY (Firebase Storage is not
// used: it needs the paid Blaze plan; photos, voice notes and small files
// live inside Firestore as base64, big files travel as Drive links).
// The config is baked in on purpose: every install of the app connects to
// the SAME group room automatically (WhatsApp-style), no server setup.
// ---------------------------------------------------------------------------
const firebaseConfig = {
  apiKey: "AIzaSyCTjOaYUBHukPJpD5l00w27XbRboJblmBE",
  authDomain: "naveed-ai-team.firebaseapp.com",
  projectId: "naveed-ai-team",
  storageBucket: "naveed-ai-team.firebasestorage.app",
  messagingSenderId: "829918102732",
  appId: "1:829918102732:web:816b35a5c0632e539eae69"
};

let db = null;
try {
  const fbApp = getApps().length ? getApp() : initializeApp(firebaseConfig);
  db = getFirestore(fbApp);
} catch (e) {
  db = null; // Firestore unavailable — the app falls back to local-only chat.
}

const GROUP_COLLECTION = 'group_messages';
const MEMBERS_COLLECTION = 'members';
const MEETINGS_COLLECTION = 'meetings';
const CHUNKS_COLLECTION = 'file_chunks';

// True when a shared file should render as an inline image preview:
// by MIME type when known, otherwise by file extension.
function isImageFile(fileName, fileMime) {
  if (fileMime && String(fileMime).toLowerCase().startsWith('image/')) return true;
  const n = String(fileName || '').toLowerCase();
  return n.endsWith('.jpg') || n.endsWith('.jpeg') || n.endsWith('.png') || n.endsWith('.webp') || n.endsWith('.gif');
}

function formatBytes(n) {
  if (n == null || isNaN(n)) return '';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1).replace(/\.0$/, '') + ' KB';
  return (n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '') + ' MB';
}

function formatDuration(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

function base64ByteLength(b64) {
  if (!b64) return 0;
  const len = b64.length;
  let pad = 0;
  if (len >= 2 && b64.slice(-2) === '==') pad = 2;
  else if (len >= 1 && b64.slice(-1) === '=') pad = 1;
  return Math.floor(len * 3 / 4) - pad;
}

// Read any local file / blob URI into a base64 string. expo-file-system
// handles native file URIs; the fetch + FileReader path covers web blob
// URIs (and is the fallback everywhere else).
async function uriToBase64(uri) {
  if (Platform.OS !== 'web') {
    try {
      const b64 = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
      if (b64) return b64;
    } catch (e) { /* fall through to the fetch path */ }
  }
  const resp = await fetch(uri);
  const blob = await resp.blob();
  return await new Promise((resolve, reject) => {
    try {
      const reader = new FileReader();
      reader.onload = () => {
        const s = String(reader.result || '');
        resolve(s.includes(',') ? s.split(',')[1] : s);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    } catch (e) { reject(e); }
  });
}

function audioExtForMime(mime) {
  const m = String(mime || '').toLowerCase();
  if (m.includes('webm')) return '.webm';
  if (m.includes('ogg')) return '.ogg';
  if (m.includes('wav')) return '.wav';
  if (m.includes('mpeg')) return '.mp3';
  return '.m4a';
}

// Voice playback source: a data URI on web; on native the base64 is
// written once into the cache and played from the file (data URIs are
// not reliable in the native player).
async function prepareAudioUri(item) {
  const mime = item.audioMime || 'audio/mp4';
  if (Platform.OS === 'web') return 'data:' + mime + ';base64,' + item.audioData;
  const path = FileSystem.cacheDirectory + 'voice-' + item.id + audioExtForMime(mime);
  const info = await FileSystem.getInfoAsync(path);
  if (!info.exists) {
    await FileSystem.writeAsStringAsync(path, item.audioData, { encoding: FileSystem.EncodingType.Base64 });
  }
  return path;
}

// ---------------------------------------------------------------------------
// Notifications (stage 1: while the app is running, foreground or
// background-alive). Native copies use expo-notifications for immediate
// local notifications; web copies use the browser Notification API plus
// an unread count in the tab title. The module is required lazily and
// native-only so the web bundle never depends on it, and every call is
// guarded so a missing native module can never crash the app.
// ---------------------------------------------------------------------------
let Notifications = null;
if (Platform.OS !== 'web') {
  try {
    Notifications = require('expo-notifications');
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: false,
        shouldSetBadge: false,
      }),
    });
  } catch (e) {
    Notifications = null;
  }
}

function truncateText(text, max = 120) {
  const s = String(text || '');
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

// Fire a notification for one incoming group message on this platform.
// Callers check the user's enabled setting before calling.
function fireIncomingNotification(senderName, text) {
  const title = senderName || 'Someone';
  const body = truncateText(text, 120);
  if (Platform.OS === 'web') {
    try {
      if (typeof window !== 'undefined' && 'Notification' in window && window.Notification.permission === 'granted') {
        // A shared tag collapses consecutive group notifications into one.
        new window.Notification(title, { body, tag: 'aihub-group' });
      }
    } catch (e) { /* Notification API unavailable — title badge still works */ }
    return;
  }
  if (Notifications) {
    try {
      const p = Notifications.scheduleNotificationAsync({
        content: { title, body },
        trigger: null, // null trigger = present immediately (local notification)
      });
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (e) { /* native module unavailable — ignore */ }
  }
}

// Ask for notification permission. Only ever called from a user gesture
// (the settings/bell toggle) or once on first launch — never in a loop.
async function requestNotificationPermission() {
  if (Platform.OS === 'web') {
    try {
      if (typeof window !== 'undefined' && 'Notification' in window && window.Notification.permission === 'default') {
        await window.Notification.requestPermission();
      }
    } catch (e) { /* ignore */ }
    return;
  }
  if (Notifications) {
    try {
      const current = await Notifications.getPermissionsAsync();
      if (!current.granted) await Notifications.requestPermissionsAsync();
    } catch (e) { /* ignore */ }
  }
}

function makeClientId() {
  return 'dev-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

// Hash colour — ONLY a last-resort fallback for members who have no
// locked identity (blueprint 4.1: known members always use their locked
// colour, never the hash).
const NAME_COLORS = ['#b7791f', '#1f7a8c', '#7a1f6d', '#20603c', '#8c3b1f', '#3b4a8c', '#5d4037', '#00695c'];
function nameColor(name) {
  const s = String(name || '?');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return NAME_COLORS[h % NAME_COLORS.length];
}

// The locked colour for a member-ish { agentId, name, color } shape.
function identityColorOf(shape) {
  if (!shape) return NAME_COLORS[0];
  if (shape.color) return shape.color;
  if (shape.agentId && MEMBER_IDENTITY[shape.agentId]) return MEMBER_IDENTITY[shape.agentId].color;
  if (shape.name === INITIAL_USER.name) return BOSS_COLOR;
  return nameColor(shape.name);
}

function initialsFor(name) {
  const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return parts.slice(0, 2).map(w => w[0].toUpperCase()).join('');
}

function dayKeyOf(tsMillis) {
  if (!tsMillis) return 'unknown';
  const d = new Date(tsMillis);
  return d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate();
}
function dayLabelOf(tsMillis) {
  if (!tsMillis) return '';
  const d = new Date(tsMillis);
  const now = new Date();
  const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (dayKeyOf(tsMillis) === dayKeyOf(now.getTime())) return 'Today';
  if (dayKeyOf(tsMillis) === dayKeyOf(yest.getTime())) return 'Yesterday';
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

// Convert one Firestore group_messages document into the UI message shape.
// A just-written doc can briefly have createdAt == null (serverTimestamp
// pending) — those sort last until the server time lands.
function fsDocToMessage(docSnap, myClientId) {
  const d = docSnap.data() || {};
  const isAgent = d.senderType === 'agent';
  const ts = d.createdAt && typeof d.createdAt.toMillis === 'function' ? d.createdAt.toMillis() : null;
  return {
    id: docSnap.id,
    fsId: docSnap.id,
    senderId: isAgent
      ? (d.agentId || 'agent')
      : (d.clientId && d.clientId === myClientId ? INITIAL_USER.id : 'remote_' + (d.clientId || d.sender || 'user')),
    senderName: d.sender || (isAgent ? 'Agent' : 'Someone'),
    text: d.text || '',
    timestamp: ts ? new Date(ts).toLocaleTimeString() : new Date().toLocaleTimeString(),
    tsMillis: ts,
    sortTs: ts != null ? ts : Number.MAX_SAFE_INTEGER,
    isBot: isAgent,
    fromFirestore: true,
    senderType: isAgent ? 'agent' : 'user',
    agentId: d.agentId || null,
    clientId: d.clientId || null,
    respondsTo: d.respondsTo || null,
    channel: d.channel || 'general',
    type: d.type || 'text',
    // Legacy Storage-era file fields (read-only support for old messages).
    fileUrl: d.fileUrl || null,
    // Tier 1 inline file / tier 2 chunked file (blueprint 4.3).
    fileData: d.fileData || null,
    fileName: d.fileName || null,
    fileMime: d.fileMime || null,
    fileSize: d.fileSize != null ? d.fileSize : null,
    chunked: !!d.chunked,
    chunkCount: d.chunkCount || 0,
    // Voice notes (blueprint 4.4).
    audioData: d.audioData || null,
    audioMime: d.audioMime || null,
    durationSec: d.durationSec || 0,
    transcript: d.transcript || '',
    // Reply / reactions / pin (blueprint 4.8).
    replyTo: d.replyTo || null,
    replyToText: d.replyToText || null,
    replyToSender: d.replyToSender || null,
    reactions: d.reactions && typeof d.reactions === 'object' ? d.reactions : {},
    pinned: !!d.pinned,
  };
}

// Convert one Firestore members document into the UI member shape.
function fsDocToMember(docSnap) {
  const d = docSnap.data() || {};
  return {
    id: docSnap.id,
    name: d.name || 'Member',
    kind: d.kind === 'agent' ? 'agent' : 'person',
    role: d.role || null,
    clientId: d.clientId || null,
    agentId: d.agentId || null,
    photoData: d.photoData || null,
    color: d.color || null,
    voiceId: d.voiceId || null,
  };
}

// Convert one Firestore meetings document into the UI meeting shape.
function fsDocToMeeting(docSnap) {
  const d = docSnap.data() || {};
  const ts = d.createdAt && typeof d.createdAt.toMillis === 'function' ? d.createdAt.toMillis() : null;
  return {
    id: docSnap.id,
    title: d.title || 'Meeting',
    style: d.style || 'board',
    createdBy: d.createdBy || null,
    status: d.status === 'ended' ? 'ended' : 'live',
    threadChannel: d.threadChannel || ('meeting_' + docSnap.id),
    createdMillis: ts,
    sortTs: ts != null ? ts : 0,
  };
}

// Circular avatar — photoData (data URI) wins, then the bundled agent
// portrait, then initials on the member's locked colour. Used for
// members everywhere, and next to chat bubbles.
function MemberAvatar({ name, size = 40, photoData = null, portrait = null, color = null }) {
  if (photoData) {
    return (
      <Image
        source={{ uri: 'data:image/jpeg;base64,' + photoData }}
        style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: '#e8e2d2' }}
      />
    );
  }
  if (portrait) {
    return (
      <Image
        source={portrait}
        style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: '#e8e2d2' }}
      />
    );
  }
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color || nameColor(name), alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: 'white', fontWeight: 'bold', fontSize: Math.max(11, size * 0.38) }}>{initialsFor(name)}</Text>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Voice note bubble — play/pause with a static waveform look and the
// transcript underneath (blueprint 4.4). Each bubble owns one imperative
// expo-audio player, created on first play and released on unmount.
// ---------------------------------------------------------------------------
function VoiceBubble({ item, isMe }) {
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const playerRef = useRef(null);
  const subRef = useRef(null);

  useEffect(() => {
    return () => {
      try { if (subRef.current) subRef.current.remove(); } catch (e) { /* ignore */ }
      try { if (playerRef.current) playerRef.current.release(); } catch (e) { /* ignore */ }
      playerRef.current = null;
    };
  }, []);

  // Deterministic pseudo-waveform from the message id.
  const bars = (() => {
    const s = String(item.id || 'voice');
    let h = 7;
    const out = [];
    for (let i = 0; i < 26; i++) {
      h = ((h * 31) + s.charCodeAt(i % s.length)) % 997;
      out.push(6 + (h % 15));
    }
    return out;
  })();

  const toggle = async () => {
    if (!ExpoAudio || !item.audioData || busy) return;
    try {
      if (playing && playerRef.current) {
        playerRef.current.pause();
        setPlaying(false);
        return;
      }
      setBusy(true);
      if (!playerRef.current) {
        const uri = await prepareAudioUri(item);
        const p = ExpoAudio.createAudioPlayer({ uri });
        playerRef.current = p;
        subRef.current = p.addListener('playbackStatusUpdate', (st) => {
          if (st && st.didJustFinish) {
            setPlaying(false);
            try { p.seekTo(0); } catch (e) { /* ignore */ }
          }
        });
      }
      try { await ExpoAudio.setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false }); } catch (e) { /* ignore */ }
      playerRef.current.play();
      setPlaying(true);
    } catch (e) {
      Alert.alert('Error', 'Could not play this voice message.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View>
      <View style={styles.voiceRow}>
        <TouchableOpacity style={[styles.voicePlayBtn, isMe ? styles.voicePlayBtnMe : null]} onPress={toggle} disabled={!ExpoAudio || busy}>
          {busy
            ? <ActivityIndicator size="small" color="#0A2A4A" />
            : <Icon name={playing ? 'pause' : 'play'} size={20} color="#0A2A4A" />}
        </TouchableOpacity>
        <View style={styles.voiceBars}>
          {bars.map((bh, i) => (
            <View key={i} style={[styles.voiceBar, { height: bh }, playing ? styles.voiceBarPlaying : null]} />
          ))}
        </View>
        <Text style={styles.voiceDuration}>{formatDuration(item.durationSec)}</Text>
      </View>
      {!!item.transcript && <Text style={styles.voiceTranscript}>{item.transcript}</Text>}
      {!!item.text && <Text style={[styles.messageText, { marginTop: 4 }]}>{item.text}</Text>}
    </View>
  );
}

// ---------------------------------------------------------------------------
// One chat message. Handles text, muster banners, files (legacy URL,
// tier-1 inline base64, tier-2 chunked), Drive links and voice notes,
// plus the reply quote, the pinned marker and reaction chips.
// ---------------------------------------------------------------------------
function MessageItem({ item, isMe, avatarName, avatarProps, deskColor, onLongPress, onReact }) {
  const anim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(anim, { toValue: 1, duration: 260, useNativeDriver: true }).start();
  }, [anim]);
  const translateY = anim.interpolate({ inputRange: [0, 1], outputRange: [12, 0] });

  const [imgAspect, setImgAspect] = useState(4 / 3);
  const [assembled, setAssembled] = useState(null); // joined base64 for chunked files
  const [fileBusy, setFileBusy] = useState(false);
  const [fileProgress, setFileProgress] = useState('');

  // Real aspect ratio for inline image previews (blueprint D14 fix).
  useEffect(() => {
    const data = item.fileData || assembled;
    if (item.type === 'file' && data && isImageFile(item.fileName, item.fileMime)) {
      let live = true;
      Image.getSize('data:' + (item.fileMime || 'image/jpeg') + ';base64,' + data,
        (w, h) => { if (live && w > 0 && h > 0) setImgAspect(w / h); },
        () => { /* keep the default ratio */ });
      return () => { live = false; };
    }
  }, [item.fileData, assembled]);

  // Muster calls render as a centred banner in the desk's accent colour.
  if (item.type === 'muster') {
    return (
      <Animated.View style={[styles.musterRow, { opacity: anim, transform: [{ translateY }] }]}>
        <TouchableOpacity
          style={[styles.musterBanner, { backgroundColor: deskColor || '#C9A227' }]}
          onLongPress={() => onLongPress && onLongPress(item)}
          activeOpacity={0.9}
        >
          <Text style={styles.musterText}>{item.text}</Text>
          <Text style={styles.musterMeta}>{item.senderName} · {item.timestamp}</Text>
        </TouchableOpacity>
      </Animated.View>
    );
  }

  const fileDataUri = () => {
    const data = item.fileData || assembled;
    return data ? 'data:' + (item.fileMime || 'application/octet-stream') + ';base64,' + data : null;
  };

  // Download/open a file whose bytes we hold (tier 1, or an assembled
  // tier 2). Web opens the data URI; native saves into the app cache and
  // says where it went.
  const openInlineFile = async () => {
    const uri = fileDataUri();
    if (!uri) return;
    if (Platform.OS === 'web') {
      Linking.openURL(uri).catch(() => {});
      return;
    }
    try {
      const safeName = String(item.fileName || 'file').replace(/[^\w.\-]+/g, '_');
      const path = FileSystem.cacheDirectory + 'dl-' + safeName;
      await FileSystem.writeAsStringAsync(path, item.fileData || assembled, { encoding: FileSystem.EncodingType.Base64 });
      Alert.alert('Saved', 'The file was saved to this app\'s files as ' + safeName + '.');
    } catch (e) {
      Alert.alert('Error', 'Could not open the file.');
    }
  };

  // Tier 2: fetch the chunks from Firestore and join them back into one
  // base64 string (blueprint 4.3), showing progress while doing it.
  const loadChunkedFile = async () => {
    if (assembled || fileBusy || !db) return;
    try {
      setFileBusy(true);
      const parts = [];
      for (let i = 0; i < item.chunkCount; i++) {
        const snap = await getDoc(doc(db, CHUNKS_COLLECTION, item.id + '_' + i));
        const d = snap.exists() ? snap.data() : null;
        if (!d || !d.data) throw new Error('missing chunk');
        parts.push(d.data);
        setFileProgress(Math.round(((i + 1) / item.chunkCount) * 100) + '%');
      }
      setAssembled(parts.join(''));
    } catch (e) {
      Alert.alert('Error', 'Could not load the file. Please try again.');
    } finally {
      setFileBusy(false);
      setFileProgress('');
    }
  };

  const onFilePress = () => {
    if (item.type === 'drive') {
      if (item.fileUrl) Linking.openURL(item.fileUrl).catch(() => {});
      return;
    }
    if (item.fileUrl) { Linking.openURL(item.fileUrl).catch(() => {}); return; } // legacy
    if (item.chunked && !assembled) { loadChunkedFile(); return; }
    if (isImageFile(item.fileName, item.fileMime)) return; // images preview inline
    openInlineFile();
  };

  let content = null;
  if (item.type === 'voice') {
    content = <VoiceBubble item={item} isMe={isMe} />;
  } else if (item.type === 'drive') {
    content = (
      <View>
        <TouchableOpacity style={styles.fileChip} onPress={onFilePress}>
          <Icon name="google-drive" size={18} color="#0A2A4A" style={{ marginRight: 7 }} />
          <View style={{ flexShrink: 1 }}>
            <Text style={styles.fileChipText} numberOfLines={2}>{item.fileName || 'Drive file'}</Text>
            <Text style={styles.fileChipSub}>Google Drive{item.fileSize ? ' · ' + formatBytes(item.fileSize) : ''}</Text>
          </View>
        </TouchableOpacity>
        {!!item.text && <Text style={[styles.messageText, { marginTop: 6 }]}>{item.text}</Text>}
      </View>
    );
  } else if (item.type === 'file') {
    const data = item.fileData || assembled;
    const showImage = isImageFile(item.fileName, item.fileMime) && (!!data || !!item.fileUrl);
    content = (
      <View>
        {showImage && (
          <Image
            source={{ uri: data ? ('data:' + (item.fileMime || 'image/jpeg') + ';base64,' + data) : item.fileUrl }}
            style={[styles.filePreview, { aspectRatio: imgAspect }]}
            resizeMode="cover"
          />
        )}
        <TouchableOpacity style={styles.fileChip} onPress={onFilePress}>
          <Icon name={item.chunked && !assembled ? 'download' : 'file-outline'} size={18} color="#0A2A4A" style={{ marginRight: 7 }} />
          <View style={{ flexShrink: 1 }}>
            <Text style={styles.fileChipText} numberOfLines={2}>{item.fileName || 'File'}</Text>
            <Text style={styles.fileChipSub}>
              {fileBusy
                ? 'Loading… ' + fileProgress
                : (item.fileSize ? formatBytes(item.fileSize) : '') + (item.chunked ? (assembled ? ' · tap to open' : ' · tap to load') : '')}
            </Text>
          </View>
        </TouchableOpacity>
        {!!item.text && <Text style={[styles.messageText, { marginTop: 6 }]}>{item.text}</Text>}
      </View>
    );
  } else {
    content = <Text style={styles.messageText}>{item.text}</Text>;
  }

  const quote = item.replyToText ? (
    <View style={styles.quoteBox}>
      <Text style={styles.quoteSender}>{item.replyToSender || 'Someone'}</Text>
      <Text style={styles.quoteText} numberOfLines={2}>{item.replyToText}</Text>
    </View>
  ) : null;

  const reactionChips = REACTION_EMOJIS
    .filter(e => item.reactions && Array.isArray(item.reactions[e]) && item.reactions[e].length)
    .map(e => (
      <TouchableOpacity key={e} style={styles.reactionChip} onPress={() => onReact && onReact(item, e)}>
        <Text style={styles.reactionChipText}>{e} {item.reactions[e].length}</Text>
      </TouchableOpacity>
    ));

  const bubbleInner = (
    <View>
      {quote}
      {content}
      <View style={styles.bubbleMetaRow}>
        {!!item.pinned && <Icon name="pin" size={11} color="#8a6d1f" style={{ marginRight: 4 }} />}
        <Text style={styles.messageTime}>{item.timestamp}</Text>
      </View>
      {reactionChips.length > 0 && <View style={styles.reactionRow}>{reactionChips}</View>}
    </View>
  );

  if (isMe) {
    return (
      <Animated.View style={[styles.myRow, { opacity: anim, transform: [{ translateY }] }]}>
        <TouchableOpacity
          style={[styles.messageBubble, styles.myMessage]}
          onLongPress={() => onLongPress && onLongPress(item)}
          activeOpacity={0.9}
        >
          {bubbleInner}
        </TouchableOpacity>
      </Animated.View>
    );
  }
  return (
    <Animated.View style={[styles.botRow, { opacity: anim, transform: [{ translateY }] }]}>
      {avatarName && <MemberAvatar name={avatarName} size={30} {...(avatarProps || {})} />}
      <TouchableOpacity
        style={[styles.messageBubble, styles.botMessage, { marginLeft: avatarName ? 8 : 0 }]}
        onLongPress={() => onLongPress && onLongPress(item)}
        activeOpacity={0.9}
      >
        <Text style={[styles.messageSender, { color: identityColorOf(item) }]}>{item.senderName}</Text>
        {bubbleInner}
      </TouchableOpacity>
    </Animated.View>
  );
}

// Keeps the screen awake while Meeting Mode is on (blueprint 4.4).
function KeepAwakeOn() {
  if (KeepAwake && KeepAwake.useKeepAwake) {
    try { KeepAwake.useKeepAwake(); } catch (e) { /* hook unavailable */ }
  }
  return null;
}

// Hosts the expo-audio recorder hook and exposes imperative controls
// through a ref, so the rest of the app never calls hooks conditionally.
function RecorderHost({ controlsRef }) {
  const recorder = ExpoAudio.useAudioRecorder(VOICE_RECORDING_OPTIONS);
  const state = ExpoAudio.useAudioRecorderState(recorder, 250);
  useEffect(() => {
    controlsRef.current = {
      isRecording: state.isRecording,
      durationMillis: state.durationMillis || 0,
      start: async () => {
        await recorder.prepareToRecordAsync();
        recorder.record();
      },
      stop: async () => {
        try { await recorder.stop(); } catch (e) { /* already stopped */ }
        return recorder.uri || null;
      },
    };
  });
  return null;
}

export default function App() {
  const [messages, setMessages] = useState([]); // local-only extras (offline sends)
  const [inputText, setInputText] = useState('');
  const [isAddAgentModalVisible, setAddAgentModalVisible] = useState(false);
  const [newMemberName, setNewMemberName] = useState('');
  const [newMemberRole, setNewMemberRole] = useState('');
  const [newMemberAgentId, setNewMemberAgentId] = useState('');
  const [isSettingsVisible, setSettingsVisible] = useState(false);
  const [settingsDraft, setSettingsDraft] = useState({});
  const [drawerVisible, setDrawerVisible] = useState(false);
  const drawerAnim = useRef(new Animated.Value(0)).current;
  const flatListRef = useRef(null);
  const inputRef = useRef(null);
  // Shared group room state.
  const [userName, setUserName] = useState(INITIAL_USER.name);
  const [clientId, setClientId] = useState(null);
  const [identityLoaded, setIdentityLoaded] = useState(false);
  const [groupMessages, setGroupMessages] = useState([]);
  const [groupOnline, setGroupOnline] = useState(false);
  const [groupLoaded, setGroupLoaded] = useState(false);
  const [members, setMembers] = useState([]);
  const [localMembers, setLocalMembers] = useState([]); // agents added while offline
  const [activeChannel, setActiveChannel] = useState('general');
  const [activeTab, setActiveTab] = useState('chat'); // 'chat' | 'meetings' | 'members'
  const [uploadingFile, setUploadingFile] = useState(false);
  const [uploadProgress, setUploadProgress] = useState('');
  const [photoUploading, setPhotoUploading] = useState(false);
  // Meetings (blueprint 4.6).
  const [meetings, setMeetings] = useState([]);
  const [localMeetings, setLocalMeetings] = useState([]);
  const [openMeetingId, setOpenMeetingId] = useState(null);
  const [createMeetingVisible, setCreateMeetingVisible] = useState(false);
  const [newMeetingTitle, setNewMeetingTitle] = useState('');
  const [newMeetingStyle, setNewMeetingStyle] = useState('board');
  const [meetingMode, setMeetingMode] = useState(false);
  const [speakingKey, setSpeakingKey] = useState(null);
  // Voice recording.
  const recorderRef = useRef(null);
  const [isRecording, setIsRecording] = useState(false);
  const isRecordingRef = useRef(false); // mirror — stop/cancel read this, not possibly-stale state
  const [recordSecs, setRecordSecs] = useState(0);
  const recordTimerRef = useRef(null);
  const recordChannelRef = useRef('general');
  const recordSecsRef = useRef(0);
  // Reply / actions / search / drive (blueprint 4.8).
  const [replyTo, setReplyTo] = useState(null);
  const [actionItem, setActionItem] = useState(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [driveVisible, setDriveVisible] = useState(false);
  const [driveUrl, setDriveUrl] = useState('');
  const [driveName, setDriveName] = useState('');
  const driveChannelRef = useRef('general');
  // Meeting auto-play machinery (refs — never re-render from these).
  const playedVoiceRef = useRef(new Set());
  const autoplayQueueRef = useRef([]);
  const autoplayBusyRef = useRef(false);
  const autoplayPlayerRef = useRef(null);
  const autoplaySubRef = useRef(null);
  const autoplaySessionRef = useRef(0);
  const meetingScrollRef = useRef(null);

  const clientIdRef = useRef(null);
  const userNameRef = useRef(INITIAL_USER.name);
  const groupOnlineRef = useRef(false);
  // Notifications state. The refs mirror the state for use inside the
  // Firestore snapshot callback, which is registered once.
  const [notificationsEnabled, setNotificationsEnabled] = useState(true);
  const notificationsEnabledRef = useRef(true);
  const seenMsgIdsRef = useRef(new Set());
  const initialSnapshotRef = useRef(false);
  const unreadRef = useRef(0);

  // Load (or create) this device's stable client id and the user's
  // display name for the shared group room.
  useEffect(() => {
    (async () => {
      try {
        let cid = await AsyncStorage.getItem('aihub_client_id');
        if (!cid) {
          cid = makeClientId();
          await AsyncStorage.setItem('aihub_client_id', cid);
        }
        clientIdRef.current = cid;
        setClientId(cid);
        const savedName = await AsyncStorage.getItem('aihub_user_name');
        if (savedName && savedName.trim()) {
          userNameRef.current = savedName.trim();
          setUserName(savedName.trim());
        }
        const savedNotif = await AsyncStorage.getItem('aihub_notifications');
        const notifOn = savedNotif !== '0'; // default ON
        notificationsEnabledRef.current = notifOn;
        setNotificationsEnabled(notifOn);
      } catch (e) { /* storage unavailable — defaults stay in place */ }
      setIdentityLoaded(true);
    })();
  }, []);

  useEffect(() => { userNameRef.current = userName; }, [userName]);

  // Web: the tab title carries the full brand name (blueprint D20 fix).
  useEffect(() => {
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      try { document.title = BASE_TITLE; } catch (e) { /* ignore */ }
    }
  }, []);

  // Keep the conversation pinned to the newest message whenever the
  // keyboard opens — without this, the keyboard covers the input bar and
  // the latest messages on Android.
  useEffect(() => {
    const evtShow = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const sub = Keyboard.addListener(evtShow, () => {
      setTimeout(() => {
        if (flatListRef.current) {
          try { flatListRef.current.scrollToEnd({ animated: true }); } catch (e) { /* list not ready */ }
        }
      }, 60);
    });
    return () => { if (sub && sub.remove) sub.remove(); };
  }, []);

  // Switching desks shows a different slice of the room — land on the
  // newest message of the newly opened desk.
  useEffect(() => {
    const t = setTimeout(() => {
      if (flatListRef.current) {
        try { flatListRef.current.scrollToEnd({ animated: false }); } catch (e) { /* list not ready */ }
      }
    }, 120);
    return () => clearTimeout(t);
  }, [activeChannel]);

  // Notification detection for the shared group room. The FIRST snapshot
  // only seeds the seen-set — history must never notify. Later snapshots
  // notify only for genuinely new docs from OTHER devices (clientId
  // different from this device's); my own messages never notify.
  const handleNewGroupMessages = (docs) => {
    const seen = seenMsgIdsRef.current;
    if (!initialSnapshotRef.current) {
      docs.forEach(d => seen.add(d.id));
      initialSnapshotRef.current = true;
      return;
    }
    const fresh = [];
    docs.forEach(d => {
      if (!seen.has(d.id)) { seen.add(d.id); fresh.push(d); }
    });
    if (!fresh.length) return;
    const incoming = fresh
      .map(d => d.data() || {})
      .filter(data => data.clientId !== clientIdRef.current);
    if (!incoming.length) return;
    // Web: while the tab is not focused, show the unread count in the
    // tab title (cleared on focus — see the effect below).
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const focused = typeof document.hasFocus === 'function' ? document.hasFocus() : !document.hidden;
      if (!focused) {
        unreadRef.current += incoming.length;
        try { document.title = `(${unreadRef.current}) ${BASE_TITLE}`; } catch (e) { /* ignore */ }
      }
    }
    if (!notificationsEnabledRef.current) return;
    // Snapshot order is newest-first; notify oldest-first, capped so a
    // burst of messages doesn't spam the notification tray.
    incoming.slice(0, 3).reverse().forEach(data => {
      const fallback = data.type === 'file' ? 'File: ' + (data.fileName || 'File')
        : data.type === 'voice' ? 'Voice message'
        : data.type === 'drive' ? 'Drive file: ' + (data.fileName || 'File')
        : data.type === 'muster' ? '08 — Muster!'
        : '';
      fireIncomingNotification(
        data.sender || (data.senderType === 'agent' ? 'Agent' : 'Someone'),
        data.text || data.transcript || fallback
      );
    });
  };

  // Web: clear the tab-title unread count when the tab regains focus.
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const clearUnread = () => {
      unreadRef.current = 0;
      try { document.title = BASE_TITLE; } catch (e) { /* ignore */ }
    };
    const onVisibility = () => { if (!document.hidden) clearUnread(); };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', clearUnread);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', clearUnread);
    };
  }, []);

  // Native: create the Android notification channel (needed before the
  // Android 13+ permission prompt can appear) and, on first launch,
  // ask for permission once when notifications are enabled.
  useEffect(() => {
    if (!identityLoaded || Platform.OS === 'web' || !Notifications) return;
    (async () => {
      try {
        if (Platform.OS === 'android' && Notifications.setNotificationChannelAsync) {
          await Notifications.setNotificationChannelAsync('group-chat', {
            name: 'Group chat',
            importance: Notifications.AndroidImportance ? Notifications.AndroidImportance.HIGH : 4,
          });
        }
      } catch (e) { /* ignore */ }
      if (notificationsEnabledRef.current) requestNotificationPermission();
    })();
  }, [identityLoaded]);

  // Subscribe to the shared group room. Firestore is the source of truth
  // for the chat; on error we simply stay in local-only mode.
  useEffect(() => {
    if (!db) { groupOnlineRef.current = false; setGroupOnline(false); return; }
    let unsub = null;
    try {
      const q = query(collection(db, GROUP_COLLECTION), orderBy('createdAt', 'desc'), limit(300));
      unsub = onSnapshot(q, (snap) => {
        groupOnlineRef.current = true;
        setGroupOnline(true);
        setGroupLoaded(true);
        const msgs = snap.docs.map(d => fsDocToMessage(d, clientIdRef.current)).reverse();
        setGroupMessages(msgs);
        handleNewGroupMessages(snap.docs);
      }, () => {
        groupOnlineRef.current = false;
        setGroupOnline(false);
      });
    } catch (e) {
      groupOnlineRef.current = false;
      setGroupOnline(false);
    }
    return () => { if (unsub) unsub(); };
  }, []);

  // Subscribe to the shared member roster.
  useEffect(() => {
    if (!db) return;
    let unsub = null;
    try {
      const q = query(collection(db, MEMBERS_COLLECTION), orderBy('createdAt', 'asc'));
      unsub = onSnapshot(q, (snap) => {
        setMembers(snap.docs.map(d => fsDocToMember(d)));
      }, () => { /* roster unavailable — local members still show */ });
    } catch (e) { /* roster unavailable — local members still show */ }
    return () => { if (unsub) unsub(); };
  }, []);

  // Subscribe to the meetings list (blueprint 4.6).
  useEffect(() => {
    if (!db) return;
    let unsub = null;
    try {
      const q = query(collection(db, MEETINGS_COLLECTION), orderBy('createdAt', 'desc'));
      unsub = onSnapshot(q, (snap) => {
        setMeetings(snap.docs.map(d => fsDocToMeeting(d)));
      }, () => { /* meetings unavailable */ });
    } catch (e) { /* meetings unavailable */ }
    return () => { if (unsub) unsub(); };
  }, []);

  // Upsert THIS device's person member, keyed by clientId so each device
  // has exactly one roster entry. createdAt is set only on first create so
  // the roster order stays stable; later runs just refresh the name.
  useEffect(() => {
    if (!db || !clientId || !identityLoaded) return;
    (async () => {
      try {
        const ref = doc(db, MEMBERS_COLLECTION, clientId);
        const snap = await getDoc(ref);
        if (snap.exists()) {
          await setDoc(ref, { name: userName, kind: 'person', clientId }, { merge: true });
        } else {
          await setDoc(ref, { name: userName, kind: 'person', clientId, createdAt: serverTimestamp() });
        }
      } catch (e) { /* roster write failed — chat still works */ }
    })();
  }, [clientId, userName, identityLoaded]);

  const allMembers = (() => {
    const seenIds = new Set();
    const byNameKind = new Map();
    const merged = [];
    [...members, ...localMembers].forEach(m => {
      if (seenIds.has(m.id)) return;
      seenIds.add(m.id);
      // Display-only merge: the shared roster can hold several entries
      // with the same name + kind (one person on two devices, repeat test
      // copies). Show ONE card per (name, kind); the Firestore documents
      // themselves are untouched.
      const key = `${m.kind}::${m.name}`;
      const existing = byNameKind.get(key);
      if (existing) {
        // If a folded duplicate is THIS device's own entry, the merged
        // card keeps the "you" tag — and identity data from any duplicate
        // wins over none.
        if (m.kind === 'person' && clientId != null && m.clientId === clientId) {
          existing.clientId = clientId;
        }
        if (!existing.photoData && m.photoData) existing.photoData = m.photoData;
        if (!existing.color && m.color) existing.color = m.color;
        if (!existing.agentId && m.agentId) existing.agentId = m.agentId;
        return;
      }
      const entry = { ...m };
      byNameKind.set(key, entry);
      merged.push(entry);
    });
    return merged;
  })();

  const allMeetings = (() => {
    const byId = new Map();
    [...localMeetings, ...meetings].forEach(m => { if (!byId.has(m.id)) byId.set(m.id, m); });
    return [...byId.values()].sort((a, b) => (b.sortTs || 0) - (a.sortTs || 0));
  })();

  const openMeeting = openMeetingId ? allMeetings.find(m => m.id === openMeetingId) || null : null;

  // Identity resolution — a message's avatar/colour comes from the raw
  // roster (clientId for people, agentId for agents, name as fallback),
  // then the bundled portrait for known agents, then initials.
  const memberForMessage = (item) => {
    if (item.agentId) {
      const byAgent = members.find(m => m.agentId && m.agentId === item.agentId);
      if (byAgent) return byAgent;
    }
    if (item.clientId) {
      const byClient = members.find(m => m.clientId && m.clientId === item.clientId);
      if (byClient) return byClient;
    }
    return members.find(m => m.name === item.senderName) || null;
  };
  const avatarPropsForMessage = (item) => {
    const member = memberForMessage(item);
    const photoData = (member && member.photoData) || null;
    const portrait = !photoData && item.agentId ? (AGENT_PORTRAITS[item.agentId] || null) : null;
    const color = identityColorOf(member || item);
    return { photoData, portrait, color };
  };
  const avatarPropsForMember = (member) => {
    const photoData = member.photoData || null;
    const portrait = !photoData && member.agentId ? (AGENT_PORTRAITS[member.agentId] || null) : null;
    return { photoData, portrait, color: identityColorOf(member) };
  };
  const myMember = (clientId && members.find(m => m.clientId && m.clientId === clientId)) || null;
  const myAvatarProps = myMember
    ? avatarPropsForMember(myMember)
    : { photoData: null, portrait: null, color: BOSS_COLOR };

  // A stable identity key for tiles / hazri / speaking states.
  const keyForMember = (member) => member.agentId ? 'agent:' + member.agentId : (member.clientId ? 'client:' + member.clientId : 'name:' + member.name);
  const keyForMessage = (item) => item.agentId ? 'agent:' + item.agentId : (item.clientId ? 'client:' + item.clientId : 'name:' + item.senderName);
  const memberMatchesMessage = (member, item) => {
    if (member.agentId && item.agentId) return member.agentId === item.agentId;
    if (member.clientId && item.clientId) return member.clientId === item.clientId;
    return member.name === item.senderName;
  };

  const openDrawer = () => {
    setDrawerVisible(true);
    Animated.timing(drawerAnim, { toValue: 1, duration: 260, useNativeDriver: true }).start();
  };
  const closeDrawer = () => {
    Animated.timing(drawerAnim, { toValue: 0, duration: 220, useNativeDriver: true }).start(({ finished }) => {
      if (finished) setDrawerVisible(false);
    });
  };
  const drawerTranslateX = drawerAnim.interpolate({ inputRange: [0, 1], outputRange: [-DRAWER_WIDTH - 10, 0] });
  const backdropOpacity = drawerAnim.interpolate({ inputRange: [0, 1], outputRange: [0, 0.45] });

  const sendLocal = (text, channel = 'general', type = 'text') => {
    const newMessage = {
      id: 'local-' + Date.now().toString(),
      senderId: INITIAL_USER.id,
      senderName: userName,
      text,
      timestamp: new Date().toLocaleTimeString(),
      tsMillis: Date.now(),
      sortTs: Date.now(),
      channel,
      type,
      reactions: {},
    };
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setMessages(prev => [...prev, newMessage]);
  };

  // The one write path into the shared room. Returns the new doc ref (or
  // null when offline). Reply fields ride along when a reply is armed.
  const postDoc = async (channel, fields, opts = {}) => {
    if (!db || !groupOnlineRef.current) return null;
    const payload = {
      sender: userNameRef.current,
      senderType: 'user',
      clientId: clientIdRef.current || 'unknown',
      channel,
      createdAt: serverTimestamp(),
      ...fields,
    };
    if (replyTo && !opts.skipReply) {
      payload.replyTo = replyTo.id;
      payload.replyToText = truncateText(replyTo.text || replyTo.transcript || replyTo.fileName || '', 140);
      payload.replyToSender = replyTo.senderName;
    }
    const ref = await addDoc(collection(db, GROUP_COLLECTION), payload);
    if (replyTo && !opts.skipReply) setReplyTo(null);
    return ref;
  };

  const sendMessage = async (channel) => {
    const text = inputText.trim();
    if (!text) return;
    setInputText('');
    const ref = await postDoc(channel, { text }).catch(() => null);
    if (!ref) { sendLocal(text, channel); if (replyTo) setReplyTo(null); }
  };

  // ---------------------------------------------------------------------
  // Meetings + the 08 muster (blueprint 4.6 / 4.7). The 08 button always
  // posts a muster message into the general desk — the room-watch
  // escalation reads group_messages — and opens (or creates) the live
  // muster meeting.
  // ---------------------------------------------------------------------
  const createMeetingDoc = async (title, style) => {
    const ref = await addDoc(collection(db, MEETINGS_COLLECTION), {
      title,
      style,
      createdBy: userNameRef.current,
      createdByClientId: clientIdRef.current || null,
      status: 'live',
      createdAt: serverTimestamp(),
    });
    await setDoc(ref, { threadChannel: 'meeting_' + ref.id }, { merge: true });
    const m = {
      id: ref.id, title, style, createdBy: userNameRef.current,
      status: 'live', threadChannel: 'meeting_' + ref.id,
      createdMillis: Date.now(), sortTs: Date.now(),
    };
    setLocalMeetings(prev => [m, ...prev.filter(x => x.id !== m.id)]);
    return m;
  };

  const ensureMusterMeeting = async () => {
    if (!db || !groupOnlineRef.current) {
      sendLocal(MUSTER_TEXT, activeChannel, 'muster');
      return;
    }
    try {
      await postDoc('general', { text: MUSTER_TEXT, type: 'muster' }, { skipReply: true });
      let m = allMeetings.find(x => x.style === 'muster' && x.status === 'live');
      if (!m) m = await createMeetingDoc('08 Muster', 'muster');
      await postDoc(m.threadChannel, { text: MUSTER_TEXT, type: 'muster' }, { skipReply: true });
      setMeetingMode(true);
      setOpenMeetingId(m.id);
      setActiveTab('meetings');
    } catch (e) {
      Alert.alert('Error', 'Could not start the muster. Please try again.');
    }
  };

  const createMeeting = async () => {
    if (!db || !groupOnlineRef.current) {
      Alert.alert('Offline', 'Meetings need the group connection.');
      return;
    }
    try {
      const title = newMeetingTitle.trim() || meetingStyleDef(newMeetingStyle).label;
      const m = await createMeetingDoc(title, newMeetingStyle);
      setCreateMeetingVisible(false);
      setNewMeetingTitle('');
      setOpenMeetingId(m.id);
    } catch (e) {
      Alert.alert('Error', 'Could not create the meeting. Please try again.');
    }
  };

  const endMeeting = async (meeting) => {
    if (!db || !meeting) return;
    try {
      await updateDoc(doc(db, MEETINGS_COLLECTION, meeting.id), { status: 'ended' });
      setLocalMeetings(prev => prev.map(x => x.id === meeting.id ? { ...x, status: 'ended' } : x));
      setMeetingMode(false);
    } catch (e) {
      Alert.alert('Error', 'Could not end the meeting.');
    }
  };

  // ---------------------------------------------------------------------
  // Files — the three free tiers (blueprint 4.3). Tier 1: inline base64.
  // Tier 2: 600 KB chunks in file_chunks. Tier 3: too big → Drive link.
  // ---------------------------------------------------------------------
  const pickAndSendFile = async (channel) => {
    if (uploadingFile) return;
    if (!db || !groupOnlineRef.current) {
      Alert.alert('Offline', 'Files can only be sent while connected to the group room.');
      return;
    }
    try {
      const result = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true });
      if (result.canceled || !result.assets || !result.assets.length) return;
      const asset = result.assets[0];
      const fileName = asset.name || ('file-' + Date.now());
      if (asset.size && asset.size > TIER2_MAX_RAW) {
        Alert.alert('Too large', 'This file is over 5 MB. Please share it through Google Drive and send the link instead.');
        return;
      }
      setUploadingFile(true);
      setUploadProgress('Reading…');
      const b64 = await uriToBase64(asset.uri);
      if (!b64) throw new Error('read failed');
      const rawSize = base64ByteLength(b64);
      if (rawSize > TIER2_MAX_RAW) {
        Alert.alert('Too large', 'This file is over 5 MB. Please share it through Google Drive and send the link instead.');
        return;
      }
      const caption = inputText.trim();
      if (caption) setInputText('');
      const replyFields = replyTo ? {
        replyTo: replyTo.id,
        replyToText: truncateText(replyTo.text || replyTo.transcript || replyTo.fileName || '', 140),
        replyToSender: replyTo.senderName,
      } : {};
      if (replyTo) setReplyTo(null);
      if (rawSize <= TIER1_MAX_RAW) {
        setUploadProgress('Sending…');
        await addDoc(collection(db, GROUP_COLLECTION), {
          type: 'file', fileData: b64, fileName,
          fileMime: asset.mimeType || null, fileSize: rawSize,
          text: caption, sender: userNameRef.current, senderType: 'user',
          clientId: clientIdRef.current || 'unknown', channel,
          createdAt: serverTimestamp(), ...replyFields,
        });
      } else {
        const chunkCount = Math.ceil(b64.length / CHUNK_B64_LEN);
        setUploadProgress('Sending…');
        const ref = await addDoc(collection(db, GROUP_COLLECTION), {
          type: 'file', chunked: true, chunkCount, fileName,
          fileMime: asset.mimeType || null, fileSize: rawSize,
          text: caption, sender: userNameRef.current, senderType: 'user',
          clientId: clientIdRef.current || 'unknown', channel,
          createdAt: serverTimestamp(), ...replyFields,
        });
        for (let i = 0; i < chunkCount; i++) {
          await setDoc(doc(db, CHUNKS_COLLECTION, ref.id + '_' + i), {
            data: b64.slice(i * CHUNK_B64_LEN, (i + 1) * CHUNK_B64_LEN),
            index: i, msgId: ref.id,
          });
          setUploadProgress('Uploading ' + Math.round(((i + 1) / chunkCount) * 100) + '%');
        }
      }
    } catch (e) {
      Alert.alert('Error', 'Could not send the file. Please try again.');
    } finally {
      setUploadingFile(false);
      setUploadProgress('');
    }
  };

  // Tier 3 — a Google Drive share link posted as a message.
  const openDriveModal = (channel) => {
    driveChannelRef.current = channel;
    setDriveVisible(true);
  };
  const sendDriveLink = async () => {
    const url = driveUrl.trim();
    if (!/^https?:\/\//i.test(url)) {
      Alert.alert('Error', 'Please paste a valid Drive link (starting with https://).');
      return;
    }
    const name = driveName.trim() || 'Drive file';
    setDriveVisible(false);
    setDriveUrl('');
    setDriveName('');
    const caption = inputText.trim();
    if (caption) setInputText('');
    const ref = await postDoc(driveChannelRef.current, {
      type: 'drive', fileUrl: url, fileName: name, text: caption,
    }).catch(() => null);
    if (!ref) Alert.alert('Offline', 'Drive links can only be sent while connected.');
  };

  // ---------------------------------------------------------------------
  // Settings -> Change photo: pick, compress to 512x512 JPEG, store the
  // base64 on my own member doc (blueprint 4.2 — no Storage involved).
  // ---------------------------------------------------------------------
  const changePhoto = async () => {
    if (photoUploading) return;
    if (!db || !clientId) {
      Alert.alert('Unavailable', 'Photo change needs the group connection.');
      return;
    }
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert('Permission required', 'Permission to access the media library is required.');
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 1,
      });
      if (result.canceled || !result.assets || !result.assets.length) return;
      setPhotoUploading(true);
      const manipulated = await ImageManipulator.manipulateAsync(
        result.assets[0].uri,
        [{ resize: { width: 512, height: 512 } }],
        { compress: 0.6, format: ImageManipulator.SaveFormat.JPEG, base64: true }
      );
      const photoData = manipulated.base64 || (await uriToBase64(manipulated.uri));
      if (!photoData) throw new Error('no image data');
      await setDoc(doc(db, MEMBERS_COLLECTION, clientId), { photoData }, { merge: true });
      Alert.alert('Saved', 'Your photo has been updated.');
    } catch (e) {
      Alert.alert('Error', 'Could not update your photo. Please try again.');
    } finally {
      setPhotoUploading(false);
    }
  };

  // ---------------------------------------------------------------------
  // Voice notes — hold the mic to record, release to send (blueprint 4.4).
  // ---------------------------------------------------------------------
  const startRecording = async (channel) => {
    if (!ExpoAudio || !recorderRef.current) {
      Alert.alert('Unavailable', 'Voice recording is not available in this build.');
      return;
    }
    if (!db || !groupOnlineRef.current) {
      Alert.alert('Offline', 'Voice messages need the group connection.');
      return;
    }
    try {
      const perm = await ExpoAudio.requestRecordingPermissionsAsync();
      if (!perm.granted) {
        Alert.alert('Permission required', 'Microphone permission is needed to record voice messages.');
        return;
      }
      await ExpoAudio.setAudioModeAsync({ playsInSilentMode: true, allowsRecording: true });
      recordChannelRef.current = channel;
      recordSecsRef.current = 0;
      setRecordSecs(0);
      await recorderRef.current.start();
      isRecordingRef.current = true;
      setIsRecording(true);
      if (recordTimerRef.current) clearInterval(recordTimerRef.current);
      recordTimerRef.current = setInterval(() => {
        const ms = recorderRef.current ? recorderRef.current.durationMillis : 0;
        const secs = Math.floor(ms / 1000);
        recordSecsRef.current = secs;
        setRecordSecs(secs);
        if (secs >= MAX_VOICE_SECONDS) stopRecording();
      }, 500);
    } catch (e) {
      isRecordingRef.current = false;
      setIsRecording(false);
      Alert.alert('Error', 'Could not start recording.');
    }
  };

  const stopRecording = async () => {
    if (recordTimerRef.current) { clearInterval(recordTimerRef.current); recordTimerRef.current = null; }
    if (!isRecordingRef.current || !recorderRef.current) { isRecordingRef.current = false; setIsRecording(false); return; }
    isRecordingRef.current = false;
    setIsRecording(false);
    try {
      const durMs = recorderRef.current.durationMillis || (recordSecsRef.current * 1000);
      const uri = await recorderRef.current.stop();
      const secs = Math.max(0, Math.round(durMs / 1000));
      if (!uri || secs < 1) return; // accidental tap — discard
      const b64 = await uriToBase64(uri);
      if (!b64) throw new Error('read failed');
      const mime = Platform.OS === 'web' ? 'audio/webm' : 'audio/mp4';
      await postDoc(recordChannelRef.current, {
        type: 'voice', audioData: b64, audioMime: mime,
        durationSec: secs, transcript: '', text: '',
      });
    } catch (e) {
      Alert.alert('Error', 'Could not send the voice message.');
    }
  };

  const cancelRecording = async () => {
    if (recordTimerRef.current) { clearInterval(recordTimerRef.current); recordTimerRef.current = null; }
    isRecordingRef.current = false;
    setIsRecording(false);
    if (recorderRef.current) {
      try { await recorderRef.current.stop(); } catch (e) { /* ignore */ }
    }
  };

  // ---------------------------------------------------------------------
  // Meeting Mode auto-play (blueprint 4.4): while a meeting screen is
  // open with Meeting Mode ON, new voice messages in that thread play
  // back-to-back, in order, and the speaker's tile lights up.
  // ---------------------------------------------------------------------
  const stopAutoplay = () => {
    autoplaySessionRef.current += 1;
    autoplayQueueRef.current = [];
    autoplayBusyRef.current = false;
    try { if (autoplaySubRef.current) autoplaySubRef.current.remove(); } catch (e) { /* ignore */ }
    autoplaySubRef.current = null;
    try { if (autoplayPlayerRef.current) autoplayPlayerRef.current.release(); } catch (e) { /* ignore */ }
    autoplayPlayerRef.current = null;
    setSpeakingKey(null);
  };

  const processAutoplayQueue = async () => {
    if (autoplayBusyRef.current || !ExpoAudio) return;
    const next = autoplayQueueRef.current.shift();
    if (!next) return;
    autoplayBusyRef.current = true;
    const session = autoplaySessionRef.current;
    try {
      const uri = await prepareAudioUri(next);
      if (session !== autoplaySessionRef.current) { autoplayBusyRef.current = false; return; }
      try { await ExpoAudio.setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false }); } catch (e) { /* ignore */ }
      const p = ExpoAudio.createAudioPlayer({ uri });
      autoplayPlayerRef.current = p;
      setSpeakingKey(keyForMessage(next));
      autoplaySubRef.current = p.addListener('playbackStatusUpdate', (st) => {
        if (st && st.didJustFinish) {
          try { if (autoplaySubRef.current) autoplaySubRef.current.remove(); } catch (e) { /* ignore */ }
          autoplaySubRef.current = null;
          try { p.release(); } catch (e) { /* ignore */ }
          if (autoplayPlayerRef.current === p) autoplayPlayerRef.current = null;
          autoplayBusyRef.current = false;
          setSpeakingKey(null);
          processAutoplayQueue();
        }
      });
      p.play();
    } catch (e) {
      autoplayBusyRef.current = false;
      setSpeakingKey(null);
      processAutoplayQueue();
    }
  };

  // Seed the played-set the moment Meeting Mode turns on (history must
  // not replay), stop everything when it turns off or the meeting closes.
  useEffect(() => {
    if (meetingMode && openMeeting) {
      groupMessages.forEach(m => {
        if (m.channel === openMeeting.threadChannel && m.type === 'voice') playedVoiceRef.current.add(m.id);
      });
    } else {
      stopAutoplay();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meetingMode, openMeetingId]);

  useEffect(() => {
    if (!meetingMode || !openMeeting || !ExpoAudio) return;
    const fresh = groupMessages
      .filter(m => m.channel === openMeeting.threadChannel && m.type === 'voice'
        && !playedVoiceRef.current.has(m.id)
        && !(m.clientId && clientIdRef.current && m.clientId === clientIdRef.current))
      .sort((a, b) => (a.sortTs || 0) - (b.sortTs || 0));
    if (!fresh.length) return;
    fresh.forEach(m => {
      playedVoiceRef.current.add(m.id);
      autoplayQueueRef.current.push(m);
    });
    processAutoplayQueue();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupMessages, meetingMode, openMeetingId]);

  // Keep the meeting thread scrolled to the newest entry.
  useEffect(() => {
    if (openMeetingId && meetingScrollRef.current) {
      const t = setTimeout(() => {
        try { meetingScrollRef.current.scrollToEnd({ animated: true }); } catch (e) { /* ignore */ }
      }, 120);
      return () => clearTimeout(t);
    }
  }, [groupMessages, openMeetingId]);

  // ---------------------------------------------------------------------
  // Reply / reactions / pin (blueprint 4.8).
  // ---------------------------------------------------------------------
  const toggleReaction = async (item, emoji) => {
    if (!db || !item.fsId) return;
    try {
      const current = item.reactions && Array.isArray(item.reactions[emoji]) ? [...item.reactions[emoji]] : [];
      const me = userNameRef.current;
      const idx = current.indexOf(me);
      if (idx >= 0) current.splice(idx, 1); else current.push(me);
      const next = { ...(item.reactions || {}), [emoji]: current };
      await updateDoc(doc(db, GROUP_COLLECTION, item.fsId), { reactions: next });
    } catch (e) { /* reaction failed silently */ }
  };

  const togglePin = async (item) => {
    if (!db || !item.fsId) return;
    try {
      await updateDoc(doc(db, GROUP_COLLECTION, item.fsId), { pinned: !item.pinned });
    } catch (e) {
      Alert.alert('Error', 'Could not update the pin.');
    }
  };

  const copyMessageText = async (item) => {
    const text = item.text || item.transcript || '';
    if (!text) return;
    try { await Clipboard.setStringAsync(text); } catch (e) { /* ignore */ }
  };

  // Add Agent registers a name (+ role, optional agent id) in the SHARED
  // roster with a colour from the rotation — no endpoint, no API key.
  const addAgent = async () => {
    const name = newMemberName.trim();
    if (!name) {
      Alert.alert('Error', 'Please give the agent a name.');
      return;
    }
    const role = newMemberRole.trim() || null;
    const agentId = (newMemberAgentId.trim() || name.toLowerCase().replace(/[^a-z0-9]+/g, '')).toLowerCase() || null;
    const color = (agentId && MEMBER_IDENTITY[agentId] && MEMBER_IDENTITY[agentId].color)
      || FALLBACK_COLORS[allMembers.length % FALLBACK_COLORS.length];
    const voiceId = (agentId && MEMBER_IDENTITY[agentId] && MEMBER_IDENTITY[agentId].voiceId) || null;
    try {
      if (db) {
        await addDoc(collection(db, MEMBERS_COLLECTION), {
          name, kind: 'agent', role, agentId, color, voiceId,
          createdAt: serverTimestamp(),
        });
      } else {
        setLocalMembers(prev => [...prev, { id: 'local-' + Date.now().toString(36), name, kind: 'agent', role, agentId, color, voiceId, clientId: null, photoData: null }]);
      }
      setAddAgentModalVisible(false);
      setNewMemberName('');
      setNewMemberRole('');
      setNewMemberAgentId('');
      Alert.alert('Success', `${name} added to the team!`);
    } catch (e) {
      Alert.alert('Error', 'Could not add the agent. Please try again.');
    }
  };

  // Notifications on/off — applies immediately (not part of the name
  // draft). Turning it ON is a user gesture, so it is the polite moment
  // to ask the platform for notification permission.
  const applyNotificationsEnabled = async (value) => {
    setNotificationsEnabled(value);
    notificationsEnabledRef.current = value;
    try { await AsyncStorage.setItem('aihub_notifications', value ? '1' : '0'); } catch (e) { /* ignore */ }
    if (value) requestNotificationPermission();
  };

  const openSettings = () => {
    setSettingsDraft({ __userName: userName });
    setSettingsVisible(true);
  };

  const saveSettings = async () => {
    try {
      const nm = (settingsDraft.__userName || '').trim();
      const finalName = nm || INITIAL_USER.name;
      setUserName(finalName);
      userNameRef.current = finalName;
      if (nm) await AsyncStorage.setItem('aihub_user_name', nm);
      else await AsyncStorage.removeItem('aihub_user_name');
      setSettingsVisible(false);
      Alert.alert('Saved', 'Your name has been saved.');
    } catch (e) {
      Alert.alert('Error', 'Could not save your name on this device.');
    }
  };

  // Tapping a member inserts a plain-text mention into the group input.
  const insertMention = (member) => {
    setActiveTab('chat');
    setInputText(prev => {
      const base = prev && !prev.endsWith(' ') ? prev + ' ' : prev;
      return `${base}@${member.name} `;
    });
    if (inputRef.current) inputRef.current.focus();
  };

  // ---------------------------------------------------------------------
  // Display lists.
  // ---------------------------------------------------------------------
  const mergedAllMessages = () => {
    const merged = [...groupMessages, ...messages];
    merged.sort((a, b) => (a.sortTs || 0) - (b.sortTs || 0));
    return merged;
  };
  const getChannelMessages = (channel) => mergedAllMessages().filter(m => (m.channel || 'general') === channel);

  const withSeparators = (list) => {
    const out = [];
    let lastDay = null;
    list.forEach(m => {
      const dk = dayKeyOf(m.tsMillis != null ? m.tsMillis : m.sortTs);
      if (dk !== lastDay) {
        out.push({ id: 'sep-' + dk + '-' + m.id, type: 'separator', label: dayLabelOf(m.tsMillis != null ? m.tsMillis : m.sortTs) });
        lastDay = dk;
      }
      out.push(m);
    });
    return out;
  };

  const getDisplayMessages = (channel) => {
    let list = getChannelMessages(channel);
    if (channel === activeChannel && searchText.trim()) {
      const q = searchText.trim().toLowerCase();
      list = list.filter(m =>
        (m.text || '').toLowerCase().includes(q)
        || (m.transcript || '').toLowerCase().includes(q)
        || (m.fileName || '').toLowerCase().includes(q)
        || (m.senderName || '').toLowerCase().includes(q));
    }
    return withSeparators(list);
  };

  const renderSeparator = (item) => (
    <View key={item.id} style={styles.separatorRow}>
      <View style={styles.separatorChip}><Text style={styles.separatorText}>{item.label}</Text></View>
    </View>
  );

  const renderMessage = ({ item }) => {
    if (item.type === 'separator') return renderSeparator(item);
    const isMe = item.fromFirestore
      ? (item.clientId != null && clientId != null && item.clientId === clientId)
      : item.senderId === INITIAL_USER.id;
    return (
      <MessageItem
        item={item}
        isMe={isMe}
        avatarName={item.senderName}
        avatarProps={avatarPropsForMessage(item)}
        deskColor={channelDef(item.channel).color}
        onLongPress={setActionItem}
        onReact={toggleReaction}
      />
    );
  };

  // The shared input bar — paperclip (files), Drive link, text, and the
  // hold-to-record mic. While recording it becomes a recording bar.
  const renderInputBar = (channel) => {
    if (isRecording) {
      return (
        <View style={styles.inputContainer}>
          <TouchableOpacity onPress={cancelRecording} style={styles.recCancelBtn}>
            <Icon name="close" size={20} color="#9E1B30" />
          </TouchableOpacity>
          <View style={styles.recInfo}>
            <View style={styles.recDot} />
            <Text style={styles.recText}>Recording… {formatDuration(recordSecs)} · release mic to send</Text>
          </View>
          <TouchableOpacity
            style={[styles.micButton, styles.micButtonActive]}
            onPressOut={stopRecording}
          >
            <Icon name="microphone" size={22} color="#ffffff" />
          </TouchableOpacity>
        </View>
      );
    }
    const hasText = !!inputText.trim();
    return (
      <View>
        {!!replyTo && (
          <View style={styles.replyBar}>
            <View style={{ flex: 1 }}>
              <Text style={styles.replyBarSender}>Replying to {replyTo.senderName}</Text>
              <Text style={styles.replyBarText} numberOfLines={1}>{replyTo.text || replyTo.transcript || replyTo.fileName || ''}</Text>
            </View>
            <TouchableOpacity onPress={() => setReplyTo(null)} style={styles.replyBarClose}>
              <Icon name="close" size={18} color="#0A2A4A" />
            </TouchableOpacity>
          </View>
        )}
        <View style={styles.inputContainer}>
          <TouchableOpacity onPress={() => pickAndSendFile(channel)} style={styles.attachButton} disabled={uploadingFile}>
            {uploadingFile
              ? <ActivityIndicator size="small" color="#0A2A4A" />
              : <Icon name="paperclip" size={20} color="#0A2A4A" />}
          </TouchableOpacity>
          <TouchableOpacity onPress={() => openDriveModal(channel)} style={styles.attachButton}>
            <Icon name="google-drive" size={19} color="#0A2A4A" />
          </TouchableOpacity>
          <TextInput
            ref={inputRef}
            style={styles.textInput}
            value={inputText}
            onChangeText={setInputText}
            placeholder={uploadingFile && uploadProgress ? uploadProgress : 'Message…'}
            placeholderTextColor="#8a94a0"
            multiline={true}
            onFocus={() => {
              setTimeout(() => {
                if (flatListRef.current) {
                  try { flatListRef.current.scrollToEnd({ animated: true }); } catch (e) { /* ignore */ }
                }
              }, 80);
            }}
          />
          {hasText ? (
            <TouchableOpacity onPress={() => sendMessage(channel)} style={styles.sendButton}>
              <Icon name="send" size={19} color="#0A2A4A" />
            </TouchableOpacity>
          ) : (
            <TouchableOpacity
              onPressIn={() => startRecording(channel)}
              onPressOut={stopRecording}
              style={styles.micButton}
            >
              <Icon name="microphone" size={21} color="#0A2A4A" />
            </TouchableOpacity>
          )}
        </View>
      </View>
    );
  };

  const renderMemberCard = (member) => {
    const isMe = member.kind === 'person' && clientId != null && member.clientId === clientId;
    const color = identityColorOf(member);
    return (
      <TouchableOpacity key={member.id} style={[styles.memberCard, { borderLeftWidth: 4, borderLeftColor: color }]} onPress={() => insertMention(member)}>
        <MemberAvatar name={member.name} size={48} {...avatarPropsForMember(member)} />
        <View style={{ flex: 1, marginLeft: 12 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Text style={styles.memberCardName}>{member.name}</Text>
            {member.kind === 'agent' && (
              <View style={styles.agentTag}><Text style={styles.agentTagText}>agent</Text></View>
            )}
            {isMe && (
              <View style={styles.youTag}><Text style={styles.youTagText}>you</Text></View>
            )}
          </View>
          <Text style={styles.memberCardRole}>{member.role || (member.kind === 'agent' ? 'Agent' : 'Member')}</Text>
        </View>
        <View style={[styles.colorDot, { backgroundColor: color }]} />
      </TouchableOpacity>
    );
  };

  // ---------------------------------------------------------------------
  // CHAT screen — desk tabs, desk header, pinned strip, messages, input.
  // ---------------------------------------------------------------------
  const renderChatScreen = () => {
    const desk = channelDef(activeChannel);
    const pinned = getChannelMessages(activeChannel).filter(m => m.pinned);
    const display = getDisplayMessages(activeChannel);
    return (
      <View style={{ flex: 1 }}>
        <View style={styles.tabBar}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            {CHANNELS.map(ch => {
              const active = activeChannel === ch.key;
              return (
                <TouchableOpacity
                  key={ch.key}
                  style={[styles.tab, active && { backgroundColor: ch.color, borderColor: ch.color }]}
                  onPress={() => setActiveChannel(ch.key)}
                >
                  <Icon name={ch.icon} size={14} color={active ? (ch.key === 'general' ? '#0A2A4A' : '#ffffff') : ch.color} style={{ marginRight: 5 }} />
                  <Text style={[styles.tabText, active && { fontWeight: 'bold', color: ch.key === 'general' ? '#0A2A4A' : '#ffffff' }]}>{ch.label}</Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        </View>

        <View style={styles.chatHeader}>
          <View style={[styles.deskAvatar, { backgroundColor: desk.color }]}>
            <Icon name={desk.icon} size={19} color={desk.key === 'general' ? '#0A2A4A' : '#ffffff'} />
          </View>
          <View style={{ marginLeft: 10, flex: 1 }}>
            <Text style={styles.chatHeaderText}>{desk.label}</Text>
            <Text style={styles.chatHeaderSub}>Group chat · {allMembers.length} members{!groupOnline ? ' · offline — local only' : ''}</Text>
          </View>
          <TouchableOpacity onPress={() => { setSearchOpen(!searchOpen); if (searchOpen) setSearchText(''); }} style={styles.bellButton}>
            <Icon name="magnify" size={19} color="#0A2A4A" />
          </TouchableOpacity>
          <TouchableOpacity onPress={() => applyNotificationsEnabled(!notificationsEnabled)} style={styles.bellButton}>
            <Icon name={notificationsEnabled ? 'bell' : 'bell-off'} size={19} color="#0A2A4A" />
          </TouchableOpacity>
        </View>

        {searchOpen && (
          <View style={styles.searchBar}>
            <Icon name="magnify" size={17} color="#6b7a89" />
            <TextInput
              style={styles.searchInput}
              value={searchText}
              onChangeText={setSearchText}
              placeholder="Search loaded messages…"
              placeholderTextColor="#8a94a0"
              autoFocus={true}
            />
            {!!searchText && (
              <Text style={styles.searchCount}>{getChannelMessages(activeChannel).length && display.filter(d => d.type !== 'separator').length} found</Text>
            )}
            <TouchableOpacity onPress={() => { setSearchOpen(false); setSearchText(''); }}>
              <Icon name="close" size={18} color="#0A2A4A" />
            </TouchableOpacity>
          </View>
        )}

        {pinned.length > 0 && (
          <View style={styles.pinnedBar}>
            <Icon name="pin" size={14} color={desk.color} style={{ marginRight: 6 }} />
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              {pinned.map(m => (
                <TouchableOpacity key={m.id} style={styles.pinnedChip} onPress={() => setActionItem(m)}>
                  <Text style={styles.pinnedChipText} numberOfLines={1}>{m.text || m.transcript || m.fileName || 'Pinned message'}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        )}

        <KeyboardAvoidingView style={styles.chatArea} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <FlatList
            ref={flatListRef}
            data={display}
            renderItem={renderMessage}
            keyExtractor={item => item.id}
            contentContainerStyle={styles.messageList}
            ListEmptyComponent={
              !groupLoaded ? (
                <View style={styles.emptyWrap}>
                  <ActivityIndicator size="large" color={desk.color} />
                  <Text style={styles.emptyText}>Loading the room…</Text>
                </View>
              ) : (
                <View style={styles.emptyWrap}>
                  <View style={[styles.emptyIconCircle, { borderColor: desk.color }]}>
                    <Icon name={desk.icon} size={30} color={desk.color} />
                  </View>
                  <Text style={[styles.emptyTitle, { color: desk.color }]}>{desk.label}</Text>
                  <Text style={styles.emptyText}>Yahan abhi kuch nahi — pehla message likhein.</Text>
                </View>
              )
            }
            onLayout={() => { if (flatListRef.current) flatListRef.current.scrollToEnd({ animated: false }); }}
            onContentSizeChange={() => { if (flatListRef.current && !searchText) flatListRef.current.scrollToEnd({ animated: true }); }}
          />
          {renderInputBar(activeChannel)}
        </KeyboardAvoidingView>
      </View>
    );
  };

  // ---------------------------------------------------------------------
  // MEETINGS list screen (blueprint 4.6).
  // ---------------------------------------------------------------------
  const renderMeetingsScreen = () => (
    <View style={{ flex: 1 }}>
      <View style={styles.screenHeader}>
        <Text style={styles.screenTitle}>Meetings</Text>
        <TouchableOpacity style={styles.newMeetingBtn} onPress={() => setCreateMeetingVisible(true)}>
          <Icon name="plus" size={16} color="#ffffff" />
          <Text style={styles.newMeetingBtnText}>New Meeting</Text>
        </TouchableOpacity>
      </View>
      <ScrollView contentContainerStyle={{ padding: 14 }}>
        {allMeetings.length === 0 && (
          <View style={styles.emptyWrap}>
            <View style={[styles.emptyIconCircle, { borderColor: '#0A2A4A' }]}>
              <Icon name="account-group" size={30} color="#0A2A4A" />
            </View>
            <Text style={[styles.emptyTitle, { color: '#0A2A4A' }]}>No meetings yet</Text>
            <Text style={styles.emptyText}>Create the first meeting — every meeting gets its own dashboard and style.</Text>
          </View>
        )}
        {allMeetings.map(m => {
          const st = meetingStyleDef(m.style);
          return (
            <TouchableOpacity key={m.id} style={styles.meetingCard} onPress={() => setOpenMeetingId(m.id)}>
              <View style={[styles.meetingBand, { backgroundColor: st.color }]} />
              <View style={[styles.meetingIconCircle, { backgroundColor: st.color }]}>
                <Icon name={st.icon} size={20} color="#ffffff" />
              </View>
              <View style={{ flex: 1, marginLeft: 12 }}>
                <Text style={styles.meetingCardTitle}>{m.title}</Text>
                <Text style={styles.meetingCardSub}>
                  {st.label} · {m.createdMillis ? new Date(m.createdMillis).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : ''}
                  {m.createdBy ? ' · by ' + m.createdBy : ''}
                </Text>
              </View>
              <View style={[styles.statusChip, m.status === 'live' ? styles.statusLive : styles.statusEnded]}>
                <Text style={[styles.statusChipText, m.status === 'live' ? styles.statusLiveText : styles.statusEndedText]}>
                  {m.status === 'live' ? 'LIVE' : 'Ended'}
                </Text>
              </View>
              <Icon name="chevron-right" size={20} color="#8a94a0" />
            </TouchableOpacity>
          );
        })}
      </ScrollView>
    </View>
  );

  // ---------------------------------------------------------------------
  // MEMBERS screen (blueprint 4.8 — the dashboard home moved here).
  // ---------------------------------------------------------------------
  const renderMembersScreen = () => (
    <View style={{ flex: 1 }}>
      <View style={styles.screenHeader}>
        <Text style={styles.screenTitle}>Members</Text>
        <TouchableOpacity style={styles.newMeetingBtn} onPress={() => setAddAgentModalVisible(true)}>
          <Icon name="plus" size={16} color="#ffffff" />
          <Text style={styles.newMeetingBtnText}>Add Agent</Text>
        </TouchableOpacity>
      </View>
      <ScrollView contentContainerStyle={{ padding: 14 }}>
        <View style={styles.welcomeCard}>
          <Text style={styles.welcomeTitle}>Welcome, {userName}</Text>
          <Text style={styles.welcomeText}>Everyone is in one shared room. Tap a member to mention them in the chat.</Text>
        </View>
        {allMembers.length
          ? allMembers.map(renderMemberCard)
          : <Text style={styles.membersEmpty}>No members yet — the roster appears here as people join.</Text>}
      </ScrollView>
    </View>
  );

  // ---------------------------------------------------------------------
  // MEETING dashboard (blueprint 4.6) — style header, member tiles with
  // present/speaking states, voice thread, recording bar, hazri list.
  // ---------------------------------------------------------------------
  const renderMeetingScreen = (meeting) => {
    const st = meetingStyleDef(meeting.style);
    const thread = getChannelMessages(meeting.threadChannel);
    const display = withSeparators(thread);
    const all = mergedAllMessages();
    const isPresent = (member) => all.some(msg =>
      memberMatchesMessage(member, msg)
      && ((msg.channel === meeting.threadChannel)
        || (msg.type === 'text' && /hazir/i.test(msg.text || '')))
      && (!meeting.createdMillis || !msg.tsMillis || msg.tsMillis >= meeting.createdMillis - 60000));
    const ended = meeting.status === 'ended';
    return (
      <View style={{ flex: 1 }}>
        {meetingMode && <KeepAwakeOn />}
        <View style={[styles.meetingHeader, { backgroundColor: st.color }]}>
          <TouchableOpacity onPress={() => { setOpenMeetingId(null); setMeetingMode(false); }} style={styles.backBtn}>
            <Icon name="arrow-left" size={21} color="#ffffff" />
          </TouchableOpacity>
          <View style={[styles.meetingHeaderIcon, { borderColor: st.accent }]}>
            <Icon name={st.icon} size={19} color="#ffffff" />
          </View>
          <View style={{ flex: 1, marginLeft: 10 }}>
            <Text style={styles.meetingHeaderTitle} numberOfLines={1}>{meeting.title}</Text>
            <Text style={styles.meetingHeaderSub}>{st.label} · {ended ? 'Ended' : 'Live'}{meeting.createdBy ? ' · by ' + meeting.createdBy : ''}</Text>
          </View>
          {!ended && (
            <TouchableOpacity
              style={styles.endMeetingBtn}
              onPress={() => Alert.alert('End meeting?', 'The thread stays as read-only history.', [
                { text: 'Cancel', style: 'cancel' },
                { text: 'End', style: 'destructive', onPress: () => endMeeting(meeting) },
              ])}
            >
              <Text style={styles.endMeetingBtnText}>End</Text>
            </TouchableOpacity>
          )}
        </View>

        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <ScrollView ref={meetingScrollRef} contentContainerStyle={{ padding: 14 }}>
            {!ended && (
              <View style={styles.meetingModeRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.meetingModeTitle}>Meeting Mode</Text>
                  <Text style={styles.meetingModeSub}>Voice replies play automatically, one by one. Replies take a little time — this is a voice meeting, not a live call.</Text>
                </View>
                <Switch value={meetingMode} onValueChange={setMeetingMode} />
              </View>
            )}
            {ended && (
              <View style={styles.endedBanner}>
                <Text style={styles.endedBannerText}>This meeting has ended — its history is read-only.</Text>
              </View>
            )}

            <Text style={styles.tilesTitle}>Members</Text>
            <View style={styles.tilesGrid}>
              {allMembers.map(member => {
                const present = isPresent(member);
                const speaking = speakingKey === keyForMember(member);
                const color = identityColorOf(member);
                return (
                  <View
                    key={member.id}
                    style={[
                      styles.tile,
                      { borderColor: speaking ? color : '#e5dfd0', borderWidth: speaking ? 3 : 1 },
                      !present && !speaking ? styles.tileAbsent : null,
                    ]}
                  >
                    <MemberAvatar name={member.name} size={54} {...avatarPropsForMember(member)} />
                    <Text style={styles.tileName} numberOfLines={1}>{member.name}</Text>
                    <View style={styles.tileStateRow}>
                      {speaking
                        ? <><Icon name="volume-high" size={13} color={color} /><Text style={[styles.tileState, { color }]}>Speaking</Text></>
                        : present
                          ? <><Icon name="check-circle" size={13} color="#20603c" /><Text style={[styles.tileState, { color: '#20603c' }]}>Hazir</Text></>
                          : <><Icon name="clock-outline" size={13} color="#8a94a0" /><Text style={[styles.tileState, { color: '#8a94a0' }]}>Intezar</Text></>}
                    </View>
                  </View>
                );
              })}
            </View>

            {meeting.style === 'muster' && (
              <View style={styles.hazriCard}>
                <Text style={styles.hazriTitle}>Hazri — 08 Muster</Text>
                {allMembers.map(member => {
                  const present = isPresent(member);
                  return (
                    <View key={member.id} style={styles.hazriRow}>
                      <Icon name={present ? 'check-circle' : 'clock-outline'} size={17} color={present ? '#20603c' : '#8a94a0'} />
                      <Text style={styles.hazriName}>{member.name}</Text>
                      <Text style={[styles.hazriState, { color: present ? '#20603c' : '#8a94a0' }]}>{present ? 'Hazir' : 'Intezar…'}</Text>
                    </View>
                  );
                })}
              </View>
            )}

            <Text style={styles.tilesTitle}>Discussion</Text>
            {display.length === 0 && (
              <Text style={styles.emptyText}>No messages in this meeting yet — hold the mic and say the first words.</Text>
            )}
            {display.map(item => {
              if (item.type === 'separator') return renderSeparator(item);
              const isMe = item.fromFirestore
                ? (item.clientId != null && clientId != null && item.clientId === clientId)
                : item.senderId === INITIAL_USER.id;
              return (
                <MessageItem
                  key={item.id}
                  item={item}
                  isMe={isMe}
                  avatarName={item.senderName}
                  avatarProps={avatarPropsForMessage(item)}
                  deskColor={st.color}
                  onLongPress={setActionItem}
                  onReact={toggleReaction}
                />
              );
            })}
          </ScrollView>
          {!ended && renderInputBar(meeting.threadChannel)}
        </KeyboardAvoidingView>
      </View>
    );
  };

  const hasLiveMeeting = allMeetings.some(m => m.status === 'live');
  const myColor = myMember ? identityColorOf(myMember) : BOSS_COLOR;
  const myRole = myMember ? (myMember.role || (myMember.kind === 'agent' ? 'Agent' : 'Team owner')) : 'Team owner';

  return (
    <SafeAreaView style={[styles.container, { paddingTop: Platform.OS === 'android' ? (StatusBar.currentHeight || 0) : 0 }]}>
      {ExpoAudio && <RecorderHost controlsRef={recorderRef} />}

      {!openMeeting && (
        <View style={styles.header}>
          <View style={styles.headerCircle} />
          <TouchableOpacity onPress={openDrawer} style={styles.menuButton}>
            <Icon name="menu" size={21} color="#0A2A4A" />
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={styles.headerTitle} numberOfLines={1}>{BRAND_NAME}</Text>
            <Text style={styles.headerSubtitle}>AI Hub</Text>
          </View>
          <TouchableOpacity onPress={() => setActiveTab('meetings')} style={styles.meetingButton}>
            <Text style={styles.meetingButtonText}>Meetings</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={ensureMusterMeeting} style={styles.musterButton}>
            <Text style={styles.musterButtonText}>08</Text>
          </TouchableOpacity>
          <View style={styles.headerAccent} />
        </View>
      )}

      {openMeeting
        ? renderMeetingScreen(openMeeting)
        : activeTab === 'chat'
          ? renderChatScreen()
          : activeTab === 'meetings'
            ? renderMeetingsScreen()
            : renderMembersScreen()}

      {!openMeeting && (
        <View style={styles.bottomTabs}>
          <TouchableOpacity style={styles.bottomTab} onPress={() => setActiveTab('chat')}>
            <Icon name="chat" size={22} color={activeTab === 'chat' ? '#0A2A4A' : '#8a94a0'} />
            <Text style={[styles.bottomTabText, activeTab === 'chat' && styles.bottomTabTextActive]}>Chat</Text>
            {activeTab === 'chat' && <View style={styles.bottomTabBar} />}
          </TouchableOpacity>
          <TouchableOpacity style={styles.bottomTab} onPress={() => setActiveTab('meetings')}>
            <Icon name="account-group" size={22} color={activeTab === 'meetings' ? '#0A2A4A' : '#8a94a0'} />
            <Text style={[styles.bottomTabText, activeTab === 'meetings' && styles.bottomTabTextActive]}>Meetings</Text>
            {hasLiveMeeting && <View style={styles.liveDot} />}
            {activeTab === 'meetings' && <View style={styles.bottomTabBar} />}
          </TouchableOpacity>
          <TouchableOpacity style={styles.bottomTab} onPress={() => setActiveTab('members')}>
            <Icon name="account-multiple" size={22} color={activeTab === 'members' ? '#0A2A4A' : '#8a94a0'} />
            <Text style={[styles.bottomTabText, activeTab === 'members' && styles.bottomTabTextActive]}>Members</Text>
            {activeTab === 'members' && <View style={styles.bottomTabBar} />}
          </TouchableOpacity>
        </View>
      )}

      {/* Slide-in drawer */}
      {drawerVisible && (
        <View style={styles.drawerRoot}>
          <Animated.View style={[styles.backdrop, { opacity: backdropOpacity }]}>
            <TouchableOpacity style={{ flex: 1 }} onPress={closeDrawer} />
          </Animated.View>
          <Animated.View style={[styles.drawer, { transform: [{ translateX: drawerTranslateX }] }]}>
            <View style={styles.drawerHeader}>
              <Text style={styles.drawerBrand}>{BRAND_NAME}</Text>
              <Text style={styles.drawerBrandSub}>AI Hub · Your AI Team</Text>
              <View style={styles.drawerUserRow}>
                <MemberAvatar name={userName} size={36} {...myAvatarProps} />
                <View style={{ marginLeft: 10 }}>
                  <Text style={styles.drawerUserName}>{userName}</Text>
                  <Text style={styles.drawerUserSub}>{myRole}</Text>
                </View>
              </View>
            </View>
            <ScrollView>
              <TouchableOpacity style={[styles.drawerItem, activeTab === 'chat' && styles.drawerItemActive]} onPress={() => { closeDrawer(); setOpenMeetingId(null); setActiveTab('chat'); }}>
                <Icon name="chat" size={20} color="#0A2A4A" style={styles.drawerIconVec} />
                <View style={{ marginLeft: 12 }}>
                  <Text style={styles.contactName}>Chat</Text>
                  <Text style={styles.drawerItemSub}>The four desks</Text>
                </View>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.drawerItem, activeTab === 'meetings' && styles.drawerItemActive]} onPress={() => { closeDrawer(); setOpenMeetingId(null); setActiveTab('meetings'); }}>
                <Icon name="account-group" size={20} color="#0A2A4A" style={styles.drawerIconVec} />
                <View style={{ marginLeft: 12 }}>
                  <Text style={styles.contactName}>Meetings</Text>
                  <Text style={styles.drawerItemSub}>Every meeting, its own dashboard</Text>
                </View>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.drawerItem, activeTab === 'members' && styles.drawerItemActive]} onPress={() => { closeDrawer(); setOpenMeetingId(null); setActiveTab('members'); }}>
                <Icon name="account-multiple" size={20} color="#0A2A4A" style={styles.drawerIconVec} />
                <View style={{ marginLeft: 12 }}>
                  <Text style={styles.contactName}>Members</Text>
                  <Text style={styles.drawerItemSub}>The whole team</Text>
                </View>
              </TouchableOpacity>

              <Text style={styles.sidebarSectionTitle}>Members</Text>
              {allMembers.map(member => (
                <TouchableOpacity
                  key={member.id}
                  style={styles.drawerItem}
                  onPress={() => { closeDrawer(); setOpenMeetingId(null); insertMention(member); }}
                >
                  <MemberAvatar name={member.name} size={42} {...avatarPropsForMember(member)} />
                  <View style={{ marginLeft: 12, flex: 1 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                      <Text style={styles.contactName}>{member.name}</Text>
                      {member.kind === 'agent' && (
                        <View style={styles.agentTag}><Text style={styles.agentTagText}>agent</Text></View>
                      )}
                    </View>
                    <Text style={styles.drawerItemSub}>{member.role || (member.kind === 'agent' ? 'Agent' : 'Member')}</Text>
                  </View>
                </TouchableOpacity>
              ))}

              <View style={styles.drawerDivider} />
              <TouchableOpacity style={styles.drawerItem} onPress={() => { closeDrawer(); openSettings(); }}>
                <Icon name="cog" size={20} color="#0A2A4A" style={styles.drawerIconVec} />
                <View style={{ marginLeft: 12 }}>
                  <Text style={styles.contactName}>Settings</Text>
                  <Text style={styles.drawerItemSub}>Photo, name & notifications</Text>
                </View>
              </TouchableOpacity>
              <TouchableOpacity style={styles.drawerItem} onPress={() => { closeDrawer(); setAddAgentModalVisible(true); }}>
                <Icon name="plus" size={20} color="#0A2A4A" style={styles.drawerIconVec} />
                <View style={{ marginLeft: 12 }}>
                  <Text style={styles.contactName}>Add Agent</Text>
                  <Text style={styles.drawerItemSub}>Add an agent for everyone</Text>
                </View>
              </TouchableOpacity>
            </ScrollView>
          </Animated.View>
        </View>
      )}

      {/* Message actions — reply, copy, pin, react (blueprint 4.8) */}
      <Modal visible={!!actionItem} animationType="fade" transparent={true} onRequestClose={() => setActionItem(null)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { width: '88%' }]}>
            <Text style={styles.modalTitle}>{actionItem ? actionItem.senderName : ''}</Text>
            {!!actionItem && !!(actionItem.text || actionItem.transcript) && (
              <Text style={styles.actionPreview} numberOfLines={3}>{actionItem.text || actionItem.transcript}</Text>
            )}
            <View style={styles.reactRowModal}>
              {REACTION_EMOJIS.map(e => {
                const mine = !!(actionItem && actionItem.reactions && Array.isArray(actionItem.reactions[e]) && actionItem.reactions[e].includes(userName));
                return (
                  <TouchableOpacity
                    key={e}
                    style={[styles.reactBtn, mine && styles.reactBtnMine]}
                    onPress={() => { if (actionItem) toggleReaction(actionItem, e); setActionItem(null); }}
                  >
                    <Text style={{ fontSize: 20 }}>{e}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            <TouchableOpacity style={styles.actionRow} onPress={() => { if (actionItem) setReplyTo(actionItem); setActionItem(null); }}>
              <Icon name="reply" size={19} color="#0A2A4A" style={{ marginRight: 10 }} />
              <Text style={styles.actionRowText}>Reply</Text>
            </TouchableOpacity>
            {!!actionItem && !!(actionItem.text || actionItem.transcript) && (
              <TouchableOpacity style={styles.actionRow} onPress={() => { if (actionItem) copyMessageText(actionItem); setActionItem(null); }}>
                <Icon name="content-copy" size={18} color="#0A2A4A" style={{ marginRight: 10 }} />
                <Text style={styles.actionRowText}>Copy text</Text>
              </TouchableOpacity>
            )}
            {!!actionItem && !!actionItem.fsId && (
              <TouchableOpacity style={styles.actionRow} onPress={() => { if (actionItem) togglePin(actionItem); setActionItem(null); }}>
                <Icon name={actionItem.pinned ? 'pin-off' : 'pin'} size={18} color="#0A2A4A" style={{ marginRight: 10 }} />
                <Text style={styles.actionRowText}>{actionItem.pinned ? 'Unpin' : 'Pin to this desk'}</Text>
              </TouchableOpacity>
            )}
            <View style={styles.modalButtons}>
              <Button title="Cancel" color="gray" onPress={() => setActionItem(null)} />
            </View>
          </View>
        </View>
      </Modal>

      {/* Settings — photo + name + identity + notifications */}
      <Modal visible={isSettingsVisible} animationType="slide" transparent={true}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { maxHeight: '88%' }]}>
            <Text style={styles.modalTitle}>Settings</Text>
            <Text style={styles.settingsNote}>Your photo and name are shown next to your messages in the shared group chat and on the member roster.</Text>
            <View style={styles.keyBlock}>
              <Text style={styles.keyLabel}>Profile photo</Text>
              <View style={styles.photoRow}>
                <MemberAvatar name={userName} size={52} {...myAvatarProps} />
                <TouchableOpacity style={styles.photoButton} onPress={changePhoto} disabled={photoUploading}>
                  <Text style={styles.photoButtonText}>{photoUploading ? 'Saving…' : 'Change photo'}</Text>
                </TouchableOpacity>
              </View>
            </View>
            <View style={styles.keyBlock}>
              <Text style={styles.keyLabel}>Your name</Text>
              <TextInput
                style={styles.keyInput}
                placeholder="Your name"
                value={settingsDraft.__userName || ''}
                onChangeText={t => setSettingsDraft(prev => ({ ...prev, __userName: t }))}
                autoCapitalize="words"
                autoCorrect={false}
              />
            </View>
            <View style={styles.keyBlock}>
              <Text style={styles.keyLabel}>Your identity</Text>
              <View style={styles.identityRow}>
                <View style={[styles.colorSwatch, { backgroundColor: myColor }]} />
                <View>
                  <Text style={styles.identityText}>Colour · {myColor}</Text>
                  <Text style={styles.identitySub}>Role · {myRole} — colour and role are set by the team admin.</Text>
                </View>
              </View>
            </View>
            <View style={styles.keyBlock}>
              <View style={styles.notifRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.keyLabel}>Notifications</Text>
                  <Text style={styles.notifHint}>Get notified when a new message arrives in the group chat.</Text>
                </View>
                <Switch value={notificationsEnabled} onValueChange={applyNotificationsEnabled} />
              </View>
            </View>
            <Text style={styles.versionText}>AI Hub · Version {APP_VERSION}</Text>
            <View style={styles.modalButtons}>
              <Button title="Cancel" color="gray" onPress={() => setSettingsVisible(false)} />
              <Button title="Save" onPress={saveSettings} />
            </View>
          </View>
        </View>
      </Modal>

      {/* Add Agent Modal — name + role + optional agent id, shared */}
      <Modal visible={isAddAgentModalVisible} animationType="slide" transparent={true}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>Add Agent</Text>
            <TextInput
              style={styles.modalInput}
              placeholder="Agent name (e.g., DataBot)"
              value={newMemberName}
              onChangeText={setNewMemberName}
            />
            <TextInput
              style={styles.modalInput}
              placeholder="Role / description (optional)"
              value={newMemberRole}
              onChangeText={setNewMemberRole}
            />
            <TextInput
              style={styles.modalInput}
              placeholder="Agent ID (optional, e.g. databot)"
              value={newMemberAgentId}
              onChangeText={setNewMemberAgentId}
              autoCapitalize="none"
              autoCorrect={false}
            />
            <View style={styles.modalButtons}>
              <Button title="Cancel" color="gray" onPress={() => setAddAgentModalVisible(false)} />
              <Button title="Add Agent" onPress={addAgent} />
            </View>
          </View>
        </View>
      </Modal>

      {/* Create Meeting Modal — title + one of the four locked styles */}
      <Modal visible={createMeetingVisible} animationType="slide" transparent={true}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { maxHeight: '88%' }]}>
            <Text style={styles.modalTitle}>New Meeting</Text>
            <TextInput
              style={styles.modalInput}
              placeholder="Meeting title"
              value={newMeetingTitle}
              onChangeText={setNewMeetingTitle}
            />
            <Text style={styles.keyLabel}>Style — har meeting ka apna dashboard</Text>
            <View style={styles.styleGrid}>
              {Object.values(MEETING_STYLES).map(st => {
                const selected = newMeetingStyle === st.key;
                return (
                  <TouchableOpacity
                    key={st.key}
                    style={[styles.styleCard, { borderColor: selected ? st.color : '#e5dfd0', borderWidth: selected ? 2 : 1 }]}
                    onPress={() => setNewMeetingStyle(st.key)}
                  >
                    <View style={[styles.styleCardBand, { backgroundColor: st.color }]} />
                    <Icon name={st.icon} size={22} color={st.color} />
                    <Text style={styles.styleCardText}>{st.label}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            <View style={styles.modalButtons}>
              <Button title="Cancel" color="gray" onPress={() => setCreateMeetingVisible(false)} />
              <Button title="Create" onPress={createMeeting} />
            </View>
          </View>
        </View>
      </Modal>

      {/* Drive link Modal — tier 3 files (blueprint 4.3) */}
      <Modal visible={driveVisible} animationType="slide" transparent={true}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>Send a Drive link</Text>
            <Text style={styles.settingsNote}>For big files: upload to your Google Drive, then paste the share link here.</Text>
            <TextInput
              style={styles.modalInput}
              placeholder="https://drive.google.com/…"
              value={driveUrl}
              onChangeText={setDriveUrl}
              autoCapitalize="none"
              autoCorrect={false}
            />
            <TextInput
              style={styles.modalInput}
              placeholder="File name (optional)"
              value={driveName}
              onChangeText={setDriveName}
            />
            <View style={styles.modalButtons}>
              <Button title="Cancel" color="gray" onPress={() => setDriveVisible(false)} />
              <Button title="Send link" onPress={sendDriveLink} />
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f7f5f0' },
  // Brand header (slim — menu, brand, Meetings, 08)
  header: { paddingHorizontal: 12, paddingVertical: 12, backgroundColor: '#ffffff', flexDirection: 'row', alignItems: 'center', overflow: 'hidden' },
  headerCircle: { position: 'absolute', right: -30, top: -45, width: 130, height: 130, borderRadius: 65, backgroundColor: 'rgba(201,162,39,0.10)' },
  headerAccent: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 3, backgroundColor: '#C9A227' },
  headerTitle: { color: '#0A2A4A', fontSize: 16, fontWeight: 'bold' },
  headerSubtitle: { color: '#6b7a89', fontSize: 11, marginTop: 1 },
  menuButton: { paddingVertical: 6, paddingHorizontal: 8, marginRight: 8, backgroundColor: '#f3eee1', borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  meetingButton: { paddingVertical: 7, paddingHorizontal: 9, marginRight: 7, backgroundColor: '#ffffff', borderWidth: 1, borderColor: '#0A2A4A', borderRadius: 8 },
  meetingButtonText: { color: '#0A2A4A', fontWeight: 'bold', fontSize: 12 },
  musterButton: { paddingVertical: 7, paddingHorizontal: 10, backgroundColor: '#C9A227', borderRadius: 8 },
  musterButtonText: { color: '#0A2A4A', fontWeight: 'bold', fontSize: 13 },
  // Desk tabs
  tabBar: { backgroundColor: '#ffffff', borderBottomWidth: 1, borderColor: '#e7e0cd', paddingHorizontal: 10, paddingVertical: 8 },
  tab: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16, borderWidth: 1, borderColor: '#ddd3b8', backgroundColor: '#ffffff', marginRight: 8 },
  tabText: { color: '#0A2A4A', fontSize: 13 },
  // Chat header + search + pinned
  chatArea: { flex: 1, backgroundColor: '#f7f5f0' },
  chatHeader: { paddingHorizontal: 14, paddingVertical: 9, backgroundColor: '#ffffff', borderBottomWidth: 1, borderColor: '#e7e0cd', flexDirection: 'row', alignItems: 'center' },
  chatHeaderText: { fontSize: 16, fontWeight: 'bold', color: '#0A2A4A' },
  chatHeaderSub: { fontSize: 12, color: '#6b7a89', marginTop: 1 },
  deskAvatar: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  bellButton: { paddingVertical: 6, paddingHorizontal: 8, borderRadius: 8, backgroundColor: '#f3eee1', marginLeft: 6, alignItems: 'center', justifyContent: 'center' },
  searchBar: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#ffffff', borderBottomWidth: 1, borderColor: '#e7e0cd', paddingHorizontal: 12, paddingVertical: 7 },
  searchInput: { flex: 1, marginLeft: 8, fontSize: 14, color: '#20303f', paddingVertical: 4 },
  searchCount: { fontSize: 12, color: '#6b7a89', marginRight: 8 },
  pinnedBar: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#fdf6e0', borderBottomWidth: 1, borderColor: '#e7e0cd', paddingHorizontal: 12, paddingVertical: 6 },
  pinnedChip: { backgroundColor: '#ffffff', borderWidth: 1, borderColor: '#ddd3b8', borderRadius: 12, paddingHorizontal: 9, paddingVertical: 4, marginRight: 7, maxWidth: 220 },
  pinnedChipText: { fontSize: 12, color: '#0A2A4A' },
  // Messages
  messageList: { padding: 14 },
  separatorRow: { alignItems: 'center', marginVertical: 10 },
  separatorChip: { backgroundColor: '#e9e2cf', borderRadius: 10, paddingHorizontal: 10, paddingVertical: 3 },
  separatorText: { fontSize: 11, color: '#5a6b7d', fontWeight: '600' },
  botRow: { flexDirection: 'row', alignItems: 'flex-end', marginBottom: 10, paddingRight: 40 },
  myRow: { alignItems: 'flex-end', marginBottom: 10 },
  messageBubble: { maxWidth: '82%', paddingHorizontal: 12, paddingVertical: 9, borderRadius: 18, shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.10, shadowRadius: 3, elevation: 2 },
  myMessage: { backgroundColor: '#f6e7c1', borderWidth: 1, borderColor: '#e8d9ae', borderBottomRightRadius: 4 },
  botMessage: { backgroundColor: '#ffffff', borderWidth: 1, borderColor: '#e5dfd0', borderBottomLeftRadius: 4 },
  messageSender: { fontSize: 12, fontWeight: 'bold', marginBottom: 2 },
  messageText: { fontSize: 15, color: '#20303f', lineHeight: 21 },
  bubbleMetaRow: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-end', marginTop: 5 },
  messageTime: { fontSize: 10, color: '#8a94a0' },
  quoteBox: { borderLeftWidth: 3, borderLeftColor: '#C9A227', backgroundColor: 'rgba(10,42,74,0.05)', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 5, marginBottom: 6 },
  quoteSender: { fontSize: 11, fontWeight: 'bold', color: '#0A2A4A' },
  quoteText: { fontSize: 12, color: '#5a6b7d' },
  reactionRow: { flexDirection: 'row', marginTop: 6 },
  reactionChip: { backgroundColor: '#f3eee1', borderRadius: 10, paddingHorizontal: 7, paddingVertical: 2, marginRight: 5 },
  reactionChipText: { fontSize: 11, color: '#0A2A4A' },
  musterRow: { alignItems: 'center', marginBottom: 12, paddingHorizontal: 10 },
  musterBanner: { borderRadius: 14, paddingHorizontal: 18, paddingVertical: 10, maxWidth: '94%', alignItems: 'center', shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.15, shadowRadius: 3, elevation: 2 },
  musterText: { color: '#ffffff', fontWeight: 'bold', fontSize: 15, textAlign: 'center' },
  musterMeta: { color: 'rgba(255,255,255,0.75)', fontSize: 10, marginTop: 3 },
  filePreview: { width: 230, maxHeight: 260, borderRadius: 10, marginBottom: 6, backgroundColor: '#eee9da' },
  fileChip: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#f7f5f0', borderWidth: 1, borderColor: '#d8cfb4', borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8 },
  fileChipText: { color: '#0A2A4A', fontSize: 13, fontWeight: '600' },
  fileChipSub: { color: '#8a94a0', fontSize: 11, marginTop: 1 },
  // Voice bubbles
  voiceRow: { flexDirection: 'row', alignItems: 'center', minWidth: 200 },
  voicePlayBtn: { width: 38, height: 38, borderRadius: 19, backgroundColor: '#f3eee1', borderWidth: 1, borderColor: '#ddd3b8', alignItems: 'center', justifyContent: 'center', marginRight: 9 },
  voicePlayBtnMe: { backgroundColor: '#ffffff' },
  voiceBars: { flexDirection: 'row', alignItems: 'center', flex: 1, height: 24 },
  voiceBar: { width: 3, borderRadius: 2, backgroundColor: '#b8ab7e', marginRight: 2 },
  voiceBarPlaying: { backgroundColor: '#0A2A4A' },
  voiceDuration: { fontSize: 12, color: '#5a6b7d', marginLeft: 7, fontWeight: '600' },
  voiceTranscript: { fontSize: 12, color: '#5a6b7d', marginTop: 6, lineHeight: 17, fontStyle: 'italic' },
  // Empty / loading states
  emptyWrap: { alignItems: 'center', paddingVertical: 46, paddingHorizontal: 30 },
  emptyIconCircle: { width: 72, height: 72, borderRadius: 36, borderWidth: 2, alignItems: 'center', justifyContent: 'center', marginBottom: 12, backgroundColor: '#ffffff' },
  emptyTitle: { fontSize: 16, fontWeight: 'bold', marginBottom: 5 },
  emptyText: { fontSize: 13, color: '#6b7a89', textAlign: 'center', lineHeight: 18 },
  // Members
  welcomeCard: { backgroundColor: '#ffffff', borderRadius: 16, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: '#e8dfc8', borderLeftWidth: 4, borderLeftColor: '#C9A227', shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.10, shadowRadius: 4, elevation: 3 },
  welcomeTitle: { color: '#0A2A4A', fontSize: 18, fontWeight: 'bold', marginBottom: 4 },
  welcomeText: { color: '#5a6b7d', fontSize: 13, lineHeight: 18 },
  membersEmpty: { fontSize: 13, color: 'gray', marginBottom: 10, marginLeft: 2 },
  memberCard: { backgroundColor: 'white', borderWidth: 1, borderColor: '#e8e2d2', borderRadius: 14, padding: 12, marginBottom: 10, flexDirection: 'row', alignItems: 'center', shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.08, shadowRadius: 2, elevation: 2 },
  memberCardName: { fontSize: 16, fontWeight: 'bold', color: '#0A2A4A' },
  memberCardRole: { fontSize: 12, color: 'gray', marginTop: 1 },
  colorDot: { width: 12, height: 12, borderRadius: 6, marginLeft: 8 },
  agentTag: { backgroundColor: '#e8f0fe', borderRadius: 8, paddingHorizontal: 7, paddingVertical: 2, marginLeft: 8 },
  agentTagText: { fontSize: 10, fontWeight: 'bold', color: '#1a73e8' },
  youTag: { backgroundColor: '#e6f4ea', borderRadius: 8, paddingHorizontal: 7, paddingVertical: 2, marginLeft: 8 },
  youTagText: { fontSize: 10, fontWeight: 'bold', color: '#137333' },
  // Input bar + recording
  replyBar: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#fdf6e0', borderTopWidth: 1, borderColor: '#e7e0cd', paddingHorizontal: 12, paddingVertical: 7 },
  replyBarSender: { fontSize: 12, fontWeight: 'bold', color: '#0A2A4A' },
  replyBarText: { fontSize: 12, color: '#5a6b7d' },
  replyBarClose: { padding: 5 },
  inputContainer: { flexDirection: 'row', paddingHorizontal: 10, paddingVertical: 8, backgroundColor: '#f7f5f0', alignItems: 'flex-end' },
  attachButton: { backgroundColor: '#ffffff', width: 46, height: 46, borderRadius: 23, borderWidth: 1, borderColor: '#ddd3b8', alignItems: 'center', justifyContent: 'center', marginRight: 8 },
  textInput: { flex: 1, backgroundColor: 'white', borderRadius: 24, paddingHorizontal: 16, paddingVertical: 10, marginRight: 8, fontSize: 15, color: '#20303f', maxHeight: 110, borderWidth: 1, borderColor: '#ddd3b8', shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.06, shadowRadius: 2, elevation: 1 },
  sendButton: { backgroundColor: '#C9A227', width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center', shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.2, shadowRadius: 3, elevation: 3 },
  micButton: { backgroundColor: '#ffffff', width: 46, height: 46, borderRadius: 23, borderWidth: 1, borderColor: '#ddd3b8', alignItems: 'center', justifyContent: 'center' },
  micButtonActive: { backgroundColor: '#9E1B30', borderColor: '#9E1B30' },
  recCancelBtn: { width: 46, height: 46, borderRadius: 23, backgroundColor: '#ffffff', borderWidth: 1, borderColor: '#e5c2c2', alignItems: 'center', justifyContent: 'center', marginRight: 8 },
  recInfo: { flex: 1, flexDirection: 'row', alignItems: 'center', height: 46 },
  recDot: { width: 11, height: 11, borderRadius: 6, backgroundColor: '#9E1B30', marginRight: 9 },
  recText: { fontSize: 13, color: '#9E1B30', fontWeight: '600', flexShrink: 1 },
  // Bottom tabs
  bottomTabs: { flexDirection: 'row', backgroundColor: '#ffffff', borderTopWidth: 1, borderColor: '#e7e0cd', paddingTop: 6, paddingBottom: 8 },
  bottomTab: { flex: 1, alignItems: 'center', justifyContent: 'center', position: 'relative', paddingVertical: 2 },
  bottomTabText: { fontSize: 11, color: '#8a94a0', marginTop: 2 },
  bottomTabTextActive: { color: '#0A2A4A', fontWeight: 'bold' },
  bottomTabBar: { position: 'absolute', top: -7, width: 34, height: 3, borderRadius: 2, backgroundColor: '#C9A227' },
  liveDot: { position: 'absolute', top: 2, right: '32%', width: 8, height: 8, borderRadius: 4, backgroundColor: '#20603c' },
  // Sub-screens (Meetings / Members headers)
  screenHeader: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#ffffff', borderBottomWidth: 1, borderColor: '#e7e0cd', paddingHorizontal: 14, paddingVertical: 11 },
  screenTitle: { flex: 1, fontSize: 18, fontWeight: 'bold', color: '#0A2A4A' },
  newMeetingBtn: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#0A2A4A', borderRadius: 8, paddingHorizontal: 11, paddingVertical: 7 },
  newMeetingBtnText: { color: '#ffffff', fontWeight: 'bold', fontSize: 12, marginLeft: 4 },
  meetingCard: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#ffffff', borderWidth: 1, borderColor: '#e8e2d2', borderRadius: 14, padding: 12, marginBottom: 10, overflow: 'hidden', shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.08, shadowRadius: 2, elevation: 2 },
  meetingBand: { position: 'absolute', left: 0, top: 0, bottom: 0, width: 5 },
  meetingIconCircle: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', marginLeft: 4 },
  meetingCardTitle: { fontSize: 15, fontWeight: 'bold', color: '#0A2A4A' },
  meetingCardSub: { fontSize: 12, color: '#6b7a89', marginTop: 2 },
  statusChip: { borderRadius: 9, paddingHorizontal: 8, paddingVertical: 3, marginRight: 6 },
  statusLive: { backgroundColor: '#e6f4ea' },
  statusEnded: { backgroundColor: '#eef0f2' },
  statusChipText: { fontSize: 10, fontWeight: 'bold' },
  statusLiveText: { color: '#137333' },
  statusEndedText: { color: '#6b7a89' },
  // Meeting dashboard
  meetingHeader: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 12 },
  backBtn: { paddingVertical: 6, paddingHorizontal: 6, marginRight: 4 },
  meetingHeaderIcon: { width: 38, height: 38, borderRadius: 19, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  meetingHeaderTitle: { color: '#ffffff', fontSize: 16, fontWeight: 'bold' },
  meetingHeaderSub: { color: 'rgba(255,255,255,0.8)', fontSize: 11, marginTop: 1 },
  endMeetingBtn: { backgroundColor: 'rgba(255,255,255,0.16)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.55)', borderRadius: 8, paddingHorizontal: 11, paddingVertical: 6 },
  endMeetingBtnText: { color: '#ffffff', fontWeight: 'bold', fontSize: 12 },
  meetingModeRow: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#ffffff', borderWidth: 1, borderColor: '#e8e2d2', borderRadius: 14, padding: 13, marginBottom: 14 },
  meetingModeTitle: { fontSize: 15, fontWeight: 'bold', color: '#0A2A4A' },
  meetingModeSub: { fontSize: 12, color: '#6b7a89', marginTop: 3, lineHeight: 17, paddingRight: 10 },
  endedBanner: { backgroundColor: '#eef0f2', borderRadius: 12, padding: 12, marginBottom: 14 },
  endedBannerText: { fontSize: 13, color: '#5a6b7d', textAlign: 'center' },
  tilesTitle: { fontSize: 13, fontWeight: 'bold', color: '#0A2A4A', marginBottom: 9, marginLeft: 2 },
  tilesGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', marginBottom: 6 },
  tile: { width: '48%', backgroundColor: '#ffffff', borderRadius: 14, paddingVertical: 14, paddingHorizontal: 8, alignItems: 'center', marginBottom: 10, shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.07, shadowRadius: 2, elevation: 2 },
  tileAbsent: { opacity: 0.45 },
  tileName: { fontSize: 14, fontWeight: 'bold', color: '#0A2A4A', marginTop: 8 },
  tileStateRow: { flexDirection: 'row', alignItems: 'center', marginTop: 4 },
  tileState: { fontSize: 11, fontWeight: '600', marginLeft: 4 },
  hazriCard: { backgroundColor: '#ffffff', borderWidth: 1, borderColor: '#e8e2d2', borderRadius: 14, padding: 13, marginBottom: 14 },
  hazriTitle: { fontSize: 14, fontWeight: 'bold', color: '#9E1B30', marginBottom: 8 },
  hazriRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 5 },
  hazriName: { flex: 1, fontSize: 14, color: '#0A2A4A', marginLeft: 9 },
  hazriState: { fontSize: 12, fontWeight: '600' },
  // Drawer
  drawerRoot: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, zIndex: 50 },
  backdrop: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: '#000' },
  drawer: { position: 'absolute', top: 0, bottom: 0, left: 0, width: DRAWER_WIDTH, backgroundColor: 'white', shadowColor: '#000', shadowOffset: { width: 2, height: 0 }, shadowOpacity: 0.25, shadowRadius: 6, elevation: 8 },
  drawerHeader: { backgroundColor: '#ffffff', padding: 16, paddingTop: 22, borderBottomWidth: 3, borderBottomColor: '#C9A227' },
  drawerBrand: { color: '#0A2A4A', fontSize: 17, fontWeight: 'bold' },
  drawerBrandSub: { color: '#6b7a89', fontSize: 11, marginTop: 2 },
  drawerUserRow: { flexDirection: 'row', alignItems: 'center', marginTop: 14 },
  drawerUserName: { color: '#0A2A4A', fontSize: 15, fontWeight: 'bold' },
  drawerUserSub: { color: '#6b7a89', fontSize: 11 },
  drawerItem: { paddingHorizontal: 14, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', borderBottomWidth: 1, borderColor: '#f2f2f2' },
  drawerItemActive: { backgroundColor: '#f6efdd' },
  drawerItemSub: { fontSize: 11, color: 'gray', marginTop: 1 },
  drawerIconVec: { width: 38, textAlign: 'center' },
  drawerDivider: { height: 8, backgroundColor: '#f0f2f5' },
  sidebarSectionTitle: { paddingHorizontal: 14, paddingTop: 12, paddingBottom: 4, fontSize: 12, color: 'gray', fontWeight: 'bold' },
  contactName: { fontSize: 16, color: '#0A2A4A' },
  // Modals
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', alignItems: 'center' },
  modalContent: { width: '86%', backgroundColor: 'white', padding: 20, borderRadius: 12 },
  modalTitle: { fontSize: 18, fontWeight: 'bold', marginBottom: 10, color: '#0A2A4A' },
  settingsNote: { fontSize: 12, color: 'gray', marginBottom: 12, lineHeight: 16 },
  keyBlock: { marginBottom: 16 },
  keyLabel: { fontSize: 15, fontWeight: 'bold', color: '#0A2A4A' },
  keyInput: { borderWidth: 1, borderColor: '#ccc', borderRadius: 8, marginTop: 8, paddingHorizontal: 10, paddingVertical: 9, fontSize: 14, backgroundColor: '#fafafa' },
  photoRow: { flexDirection: 'row', alignItems: 'center', marginTop: 10 },
  photoButton: { marginLeft: 14, backgroundColor: '#0A2A4A', borderRadius: 8, paddingHorizontal: 14, paddingVertical: 10 },
  photoButtonText: { color: 'white', fontWeight: 'bold', fontSize: 13 },
  identityRow: { flexDirection: 'row', alignItems: 'center', marginTop: 9 },
  colorSwatch: { width: 30, height: 30, borderRadius: 15, marginRight: 11, borderWidth: 1, borderColor: '#e5dfd0' },
  identityText: { fontSize: 14, color: '#0A2A4A', fontWeight: '600' },
  identitySub: { fontSize: 11, color: 'gray', marginTop: 2 },
  notifRow: { flexDirection: 'row', alignItems: 'center' },
  notifHint: { fontSize: 12, color: 'gray', marginTop: 3, lineHeight: 16, paddingRight: 10 },
  versionText: { fontSize: 11, color: '#8a94a0', textAlign: 'center', marginBottom: 6 },
  modalInput: { borderBottomWidth: 1, borderColor: '#ccc', marginBottom: 15, paddingVertical: 8, fontSize: 16 },
  modalButtons: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 10 },
  actionPreview: { fontSize: 13, color: '#5a6b7d', lineHeight: 18, marginBottom: 6 },
  reactRowModal: { flexDirection: 'row', marginVertical: 10 },
  reactBtn: { backgroundColor: '#f3eee1', borderRadius: 12, paddingHorizontal: 14, paddingVertical: 8, marginRight: 9 },
  reactBtnMine: { backgroundColor: '#f6e7c1', borderWidth: 1, borderColor: '#C9A227' },
  actionRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 11, borderTopWidth: 1, borderColor: '#f0ead8' },
  actionRowText: { fontSize: 15, color: '#0A2A4A' },
  styleGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', marginTop: 10, marginBottom: 4 },
  styleCard: { width: '48%', backgroundColor: '#ffffff', borderRadius: 12, padding: 12, marginBottom: 10, overflow: 'hidden', alignItems: 'flex-start' },
  styleCardBand: { position: 'absolute', left: 0, top: 0, bottom: 0, width: 5 },
  styleCardText: { fontSize: 13, fontWeight: 'bold', color: '#0A2A4A', marginTop: 7, marginLeft: 4 },
});
