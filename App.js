import React, { useState, useEffect, useRef } from 'react';
import { View, Text, TextInput, Button, FlatList, StyleSheet, TouchableOpacity, SafeAreaView, KeyboardAvoidingView, Platform, ScrollView, Modal, Alert, Animated, LayoutAnimation, UIManager, Dimensions, Switch, Keyboard } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { initializeApp, getApps, getApp } from 'firebase/app';
import { getFirestore, collection, doc, addDoc, setDoc, getDoc, onSnapshot, query, orderBy, limit, serverTimestamp } from 'firebase/firestore';

if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

const BRAND_NAME = 'Naveed Tareen AI Team';
const DRAWER_WIDTH = Math.min(320, Dimensions.get('window').width * 0.85);

const INITIAL_USER = { id: 'user_1', name: 'Naveed' };

// ---------------------------------------------------------------------------
// Shared group room — Firebase / Firestore.
// The config is baked in on purpose: every install of the app connects to
// the SAME group room automatically (WhatsApp-style), no server setup screen.
// There is exactly ONE conversation: the dashboard group chat, stored in
// 'group_messages'. The shared member roster lives in 'members'.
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

const BASE_TITLE = 'AI Hub';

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

// Stable colour for a person's name label in the group chat.
const NAME_COLORS = ['#b7791f', '#1f7a8c', '#7a1f6d', '#20603c', '#8c3b1f', '#3b4a8c', '#5d4037', '#00695c'];
function nameColor(name) {
  const s = String(name || '?');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return NAME_COLORS[h % NAME_COLORS.length];
}

function initialsFor(name) {
  const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return parts.slice(0, 2).map(w => w[0].toUpperCase()).join('');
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
    sortTs: ts != null ? ts : Number.MAX_SAFE_INTEGER,
    isBot: isAgent,
    fromFirestore: true,
    senderType: isAgent ? 'agent' : 'user',
    agentId: d.agentId || null,
    clientId: d.clientId || null,
    respondsTo: d.respondsTo || null,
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
  };
}

// Circular avatar with initials — used for members everywhere, and for
// agent messages in the chat. Persons and agents look the same; agents
// get a small "agent" tag next to their name instead.
function MemberAvatar({ name, size = 40 }) {
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: nameColor(name), alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: 'white', fontWeight: 'bold', fontSize: Math.max(11, size * 0.38) }}>{initialsFor(name)}</Text>
    </View>
  );
}

function MessageItem({ item, isMe, avatarName }) {
  const anim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(anim, { toValue: 1, duration: 260, useNativeDriver: true }).start();
  }, [anim]);
  const translateY = anim.interpolate({ inputRange: [0, 1], outputRange: [12, 0] });

  if (isMe) {
    return (
      <Animated.View style={[styles.myRow, { opacity: anim, transform: [{ translateY }] }]}>
        <View style={[styles.messageBubble, styles.myMessage]}>
          <Text style={styles.messageText}>{item.text}</Text>
          <Text style={styles.messageTime}>{item.timestamp}</Text>
        </View>
      </Animated.View>
    );
  }
  return (
    <Animated.View style={[styles.botRow, { opacity: anim, transform: [{ translateY }] }]}>
      {avatarName && <MemberAvatar name={avatarName} size={30} />}
      <View style={[styles.messageBubble, styles.botMessage, { marginLeft: avatarName ? 8 : 0 }]}>
        <Text style={[styles.messageSender, { color: nameColor(item.senderName) }]}>{item.senderName}</Text>
        <Text style={styles.messageText}>{item.text}</Text>
        <Text style={styles.messageTime}>{item.timestamp}</Text>
      </View>
    </Animated.View>
  );
}

export default function App() {
  const [messages, setMessages] = useState([]); // local-only extras (offline sends)
  const [inputText, setInputText] = useState('');
  const [isAddAgentModalVisible, setAddAgentModalVisible] = useState(false);
  const [newMemberName, setNewMemberName] = useState('');
  const [newMemberRole, setNewMemberRole] = useState('');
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
  const [members, setMembers] = useState([]);
  const [localMembers, setLocalMembers] = useState([]); // agents added while offline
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
      fireIncomingNotification(
        data.sender || (data.senderType === 'agent' ? 'Agent' : 'Someone'),
        data.text || ''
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
      const q = query(collection(db, GROUP_COLLECTION), orderBy('createdAt', 'desc'), limit(200));
      unsub = onSnapshot(q, (snap) => {
        groupOnlineRef.current = true;
        setGroupOnline(true);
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
        // card keeps the "you" tag.
        if (m.kind === 'person' && clientId != null && m.clientId === clientId) {
          existing.clientId = clientId;
        }
        return;
      }
      const entry = { ...m };
      byNameKind.set(key, entry);
      merged.push(entry);
    });
    return merged;
  })();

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

  const sendLocal = (text) => {
    const newMessage = {
      id: Date.now().toString(),
      senderId: INITIAL_USER.id,
      senderName: userName,
      text,
      timestamp: new Date().toLocaleTimeString(),
      sortTs: Date.now(),
    };
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setMessages(prev => [...prev, newMessage]);
  };

  const sendMessage = () => {
    const text = inputText.trim();
    if (!text) return;
    // While connected: write to Firestore — the subscription delivers it
    // back to every device, including this one. If the write fails, fall
    // back to a local-only message.
    if (db && groupOnlineRef.current) {
      setInputText('');
      addDoc(collection(db, GROUP_COLLECTION), {
        text,
        sender: userNameRef.current,
        senderType: 'user',
        clientId: clientIdRef.current || 'unknown',
        createdAt: serverTimestamp(),
      }).catch(() => { sendLocal(text); });
      return;
    }
    setInputText('');
    sendLocal(text);
  };

  // Add Agent now only registers a name (+ optional role) in the SHARED
  // roster — no endpoint, no API key. Everyone sees the new member.
  const addAgent = async () => {
    const name = newMemberName.trim();
    if (!name) {
      Alert.alert('Error', 'Please give the agent a name.');
      return;
    }
    const role = newMemberRole.trim() || null;
    try {
      if (db) {
        await addDoc(collection(db, MEMBERS_COLLECTION), {
          name,
          kind: 'agent',
          role,
          createdAt: serverTimestamp(),
        });
      } else {
        setLocalMembers(prev => [...prev, { id: 'local-' + Date.now().toString(36), name, kind: 'agent', role, clientId: null }]);
      }
      setAddAgentModalVisible(false);
      setNewMemberName('');
      setNewMemberRole('');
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
    setInputText(prev => {
      const base = prev && !prev.endsWith(' ') ? prev + ' ' : prev;
      return `${base}@${member.name} `;
    });
    if (inputRef.current) inputRef.current.focus();
  };

  const getChatMessages = () => {
    // Firestore messages are the source of truth; local entries are
    // local-only extras (offline sends) merged in by time.
    if (!groupMessages.length) return messages;
    const merged = [...groupMessages, ...messages];
    merged.sort((a, b) => (a.sortTs || 0) - (b.sortTs || 0));
    return merged;
  };

  const renderMemberCard = (member) => {
    const isMe = member.kind === 'person' && clientId != null && member.clientId === clientId;
    return (
      <TouchableOpacity key={member.id} style={styles.memberCard} onPress={() => insertMention(member)}>
        <MemberAvatar name={member.name} size={48} />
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
      </TouchableOpacity>
    );
  };

  const renderDashboardHome = () => (
    <View style={styles.homeWrap}>
      <View style={styles.welcomeCard}>
        <Text style={styles.welcomeTitle}>Welcome, {userName}</Text>
        <Text style={styles.welcomeText}>Everyone is in one shared chat. Tap a member to mention them.</Text>
      </View>
      <Text style={styles.membersTitle}>Members</Text>
      {allMembers.length
        ? allMembers.map(renderMemberCard)
        : <Text style={styles.membersEmpty}>No members yet — the roster appears here as people join.</Text>}
    </View>
  );

  const renderMessage = ({ item }) => {
    // My own messages (same clientId) go right/green; everyone else's go
    // left/white with their name in a stable colour. Agent messages also
    // get an avatar next to the bubble.
    const isMe = item.fromFirestore
      ? (item.clientId != null && clientId != null && item.clientId === clientId)
      : item.senderId === INITIAL_USER.id;
    return (
      <MessageItem
        item={item}
        isMe={isMe}
        avatarName={item.senderName}
      />
    );
  };

  return (
    <SafeAreaView style={styles.container}>
      {/* Brand header */}
      <View style={styles.header}>
        <View style={styles.headerCircle} />
        <TouchableOpacity onPress={openDrawer} style={styles.menuButton}>
          <Text style={styles.menuButtonText}>☰</Text>
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={styles.headerTitle}>{BRAND_NAME}</Text>
          <Text style={styles.headerSubtitle}>AI Hub</Text>
        </View>
        <TouchableOpacity onPress={() => setAddAgentModalVisible(true)} style={styles.addButton}>
          <Text style={styles.addButtonText}>+ Agent</Text>
        </TouchableOpacity>
        <View style={styles.headerAccent} />
      </View>

      {/* Chat bar */}
      <View style={styles.chatHeader}>
        <View style={styles.groupAvatar}><Text style={styles.groupAvatarText}>NT</Text></View>
        <View style={{ marginLeft: 10, flex: 1 }}>
          <Text style={styles.chatHeaderText}>Main Dashboard</Text>
          <Text style={styles.chatHeaderSub}>Group chat · {allMembers.length} members{!groupOnline ? ' · offline — local only' : ''}</Text>
        </View>
        <TouchableOpacity onPress={() => applyNotificationsEnabled(!notificationsEnabled)} style={styles.bellButton}>
          <Text style={styles.bellButtonText}>{notificationsEnabled ? '🔔' : '🔕'}</Text>
        </TouchableOpacity>
      </View>

      <KeyboardAvoidingView style={styles.chatArea} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <FlatList
          ref={flatListRef}
          data={getChatMessages()}
          renderItem={renderMessage}
          keyExtractor={item => item.id}
          contentContainerStyle={styles.messageList}
          ListHeaderComponent={renderDashboardHome}
          onLayout={() => { if (flatListRef.current) flatListRef.current.scrollToEnd({ animated: false }); }}
          onContentSizeChange={() => { if (flatListRef.current) flatListRef.current.scrollToEnd({ animated: true }); }}
        />

        <View style={styles.inputContainer}>
          <TextInput
            ref={inputRef}
            style={styles.textInput}
            value={inputText}
            onChangeText={setInputText}
            placeholder="Message…"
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
          <TouchableOpacity onPress={sendMessage} style={styles.sendButton}>
            <Text style={styles.sendButtonText}>➤</Text>
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>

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
                <View style={styles.userAvatar}><Text style={styles.userAvatarText}>{initialsFor(userName)}</Text></View>
                <View style={{ marginLeft: 10 }}>
                  <Text style={styles.drawerUserName}>{userName}</Text>
                  <Text style={styles.drawerUserSub}>Team owner</Text>
                </View>
              </View>
            </View>
            <ScrollView>
              <TouchableOpacity
                style={[styles.drawerItem, styles.drawerItemActive]}
                onPress={closeDrawer}
              >
                <View style={styles.groupAvatar}><Text style={styles.groupAvatarText}>NT</Text></View>
                <View style={{ marginLeft: 12 }}>
                  <Text style={styles.contactName}>Dashboard (Group)</Text>
                  <Text style={styles.drawerItemSub}>Everyone in one chat</Text>
                </View>
              </TouchableOpacity>

              <Text style={styles.sidebarSectionTitle}>Members</Text>
              {allMembers.map(member => (
                <TouchableOpacity
                  key={member.id}
                  style={styles.drawerItem}
                  onPress={() => { closeDrawer(); insertMention(member); }}
                >
                  <MemberAvatar name={member.name} size={42} />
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
                <Text style={styles.drawerIcon}>⚙</Text>
                <View style={{ marginLeft: 12 }}>
                  <Text style={styles.contactName}>Settings</Text>
                  <Text style={styles.drawerItemSub}>Name & notifications</Text>
                </View>
              </TouchableOpacity>
              <TouchableOpacity style={styles.drawerItem} onPress={() => { closeDrawer(); setAddAgentModalVisible(true); }}>
                <Text style={styles.drawerIcon}>＋</Text>
                <View style={{ marginLeft: 12 }}>
                  <Text style={styles.contactName}>Add Agent</Text>
                  <Text style={styles.drawerItemSub}>Add an agent for everyone</Text>
                </View>
              </TouchableOpacity>
            </ScrollView>
          </Animated.View>
        </View>
      )}

      {/* Settings — just your name */}
      <Modal visible={isSettingsVisible} animationType="slide" transparent={true}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { maxHeight: '88%' }]}>
            <Text style={styles.modalTitle}>Settings</Text>
            <Text style={styles.settingsNote}>Your name is shown as your sender name in the shared group chat and on the member roster.</Text>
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
              <View style={styles.notifRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.keyLabel}>Notifications</Text>
                  <Text style={styles.notifHint}>Get notified when a new message arrives in the group chat.</Text>
                </View>
                <Switch value={notificationsEnabled} onValueChange={applyNotificationsEnabled} />
              </View>
            </View>
            <View style={styles.modalButtons}>
              <Button title="Cancel" color="gray" onPress={() => setSettingsVisible(false)} />
              <Button title="Save" onPress={saveSettings} />
            </View>
          </View>
        </View>
      </Modal>

      {/* Add Agent Modal — name + optional role, shared with everyone */}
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
                <View style={styles.modalButtons}>
                    <Button title="Cancel" color="gray" onPress={() => setAddAgentModalVisible(false)} />
                    <Button title="Add Agent" onPress={addAgent} />
                </View>
            </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#e9edf1' },
  header: { paddingHorizontal: 14, paddingVertical: 12, backgroundColor: '#0a2e3f', flexDirection: 'row', alignItems: 'center', overflow: 'hidden' },
  headerCircle: { position: 'absolute', right: -30, top: -45, width: 130, height: 130, borderRadius: 65, backgroundColor: 'rgba(201,162,39,0.14)' },
  headerAccent: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 3, backgroundColor: '#c9a227' },
  headerTitle: { color: 'white', fontSize: 18, fontWeight: 'bold' },
  headerSubtitle: { color: 'rgba(255,255,255,0.75)', fontSize: 11, marginTop: 1 },
  menuButton: { paddingVertical: 6, paddingHorizontal: 8, marginRight: 8, backgroundColor: 'rgba(255,255,255,0.15)', borderRadius: 8 },
  menuButtonText: { color: 'white', fontSize: 18, fontWeight: 'bold' },
  addButton: { padding: 8, backgroundColor: 'rgba(255,255,255,0.2)', borderRadius: 8 },
  addButtonText: { color: 'white', fontWeight: 'bold' },
  chatArea: { flex: 1, backgroundColor: '#e7ebee' },
  chatHeader: { paddingHorizontal: 14, paddingVertical: 9, backgroundColor: '#ffffff', borderBottomWidth: 1, borderColor: '#dde3e8', flexDirection: 'row', alignItems: 'center' },
  chatHeaderText: { fontSize: 16, fontWeight: 'bold', color: '#12222e' },
  chatHeaderSub: { fontSize: 12, color: '#0e7a5f', marginTop: 1 },
  groupAvatar: { width: 38, height: 38, borderRadius: 19, backgroundColor: '#0a2e3f', alignItems: 'center', justifyContent: 'center' },
  groupAvatarText: { color: 'white', fontWeight: 'bold', fontSize: 13 },
  messageList: { padding: 14 },
  botRow: { flexDirection: 'row', alignItems: 'flex-end', marginBottom: 10, paddingRight: 40 },
  myRow: { alignItems: 'flex-end', marginBottom: 10 },
  messageBubble: { maxWidth: '82%', paddingHorizontal: 12, paddingVertical: 9, borderRadius: 18, shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.14, shadowRadius: 3, elevation: 2 },
  myMessage: { backgroundColor: '#d3f1da', borderBottomRightRadius: 4 },
  botMessage: { backgroundColor: 'white', borderBottomLeftRadius: 4 },
  messageSender: { fontSize: 12, fontWeight: 'bold', marginBottom: 2 },
  messageText: { fontSize: 15, color: '#1c2733', lineHeight: 21 },
  messageTime: { fontSize: 10, color: '#7d8894', alignSelf: 'flex-end', marginTop: 5 },
  homeWrap: { marginBottom: 6 },
  welcomeCard: { backgroundColor: '#0a2e3f', borderRadius: 16, padding: 16, marginBottom: 12, borderLeftWidth: 4, borderLeftColor: '#c9a227', shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.18, shadowRadius: 4, elevation: 3 },
  welcomeTitle: { color: 'white', fontSize: 18, fontWeight: 'bold', marginBottom: 4 },
  welcomeText: { color: 'rgba(255,255,255,0.85)', fontSize: 13, lineHeight: 18 },
  membersTitle: { fontSize: 13, fontWeight: 'bold', color: '#555', marginBottom: 8, marginLeft: 2 },
  membersEmpty: { fontSize: 13, color: 'gray', marginBottom: 10, marginLeft: 2 },
  memberCard: { backgroundColor: 'white', borderRadius: 14, padding: 12, marginBottom: 10, flexDirection: 'row', alignItems: 'center', shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.1, shadowRadius: 2, elevation: 2 },
  memberCardName: { fontSize: 16, fontWeight: 'bold' },
  memberCardRole: { fontSize: 12, color: 'gray', marginTop: 1 },
  agentTag: { backgroundColor: '#e8f0fe', borderRadius: 8, paddingHorizontal: 7, paddingVertical: 2, marginLeft: 8 },
  agentTagText: { fontSize: 10, fontWeight: 'bold', color: '#1a73e8' },
  youTag: { backgroundColor: '#e6f4ea', borderRadius: 8, paddingHorizontal: 7, paddingVertical: 2, marginLeft: 8 },
  youTagText: { fontSize: 10, fontWeight: 'bold', color: '#137333' },
  inputContainer: { flexDirection: 'row', paddingHorizontal: 10, paddingVertical: 8, backgroundColor: '#e7ebee', alignItems: 'flex-end' },
  textInput: { flex: 1, backgroundColor: 'white', borderRadius: 24, paddingHorizontal: 16, paddingVertical: 10, marginRight: 8, fontSize: 15, color: '#1c2733', maxHeight: 110, borderWidth: 1, borderColor: '#dde3e8', shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.08, shadowRadius: 2, elevation: 1 },
  sendButton: { backgroundColor: '#0e7a5f', width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center', shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.2, shadowRadius: 3, elevation: 3 },
  sendButtonText: { color: 'white', fontWeight: 'bold', fontSize: 17, marginLeft: 2 },
  drawerRoot: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, zIndex: 50 },
  backdrop: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: '#000' },
  drawer: { position: 'absolute', top: 0, bottom: 0, left: 0, width: DRAWER_WIDTH, backgroundColor: 'white', shadowColor: '#000', shadowOffset: { width: 2, height: 0 }, shadowOpacity: 0.25, shadowRadius: 6, elevation: 8 },
  drawerHeader: { backgroundColor: '#0a2e3f', padding: 16, paddingTop: 22 },
  drawerBrand: { color: 'white', fontSize: 17, fontWeight: 'bold' },
  drawerBrandSub: { color: 'rgba(255,255,255,0.75)', fontSize: 11, marginTop: 2 },
  drawerUserRow: { flexDirection: 'row', alignItems: 'center', marginTop: 14 },
  userAvatar: { width: 36, height: 36, borderRadius: 18, backgroundColor: '#0e7a5f', alignItems: 'center', justifyContent: 'center' },
  userAvatarText: { color: 'white', fontWeight: 'bold', fontSize: 13 },
  drawerUserName: { color: 'white', fontSize: 15, fontWeight: 'bold' },
  drawerUserSub: { color: 'rgba(255,255,255,0.7)', fontSize: 11 },
  drawerItem: { paddingHorizontal: 14, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', borderBottomWidth: 1, borderColor: '#f2f2f2' },
  drawerItemActive: { backgroundColor: '#e9edef' },
  drawerItemSub: { fontSize: 11, color: 'gray', marginTop: 1 },
  drawerIcon: { fontSize: 20, color: '#0a2e3f', width: 38, textAlign: 'center' },
  drawerDivider: { height: 8, backgroundColor: '#f0f2f5' },
  sidebarSectionTitle: { paddingHorizontal: 14, paddingTop: 12, paddingBottom: 4, fontSize: 12, color: 'gray', fontWeight: 'bold' },
  contactName: { fontSize: 16 },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', alignItems: 'center' },
  modalContent: { width: '86%', backgroundColor: 'white', padding: 20, borderRadius: 12 },
  modalTitle: { fontSize: 18, fontWeight: 'bold', marginBottom: 10 },
  settingsNote: { fontSize: 12, color: 'gray', marginBottom: 12, lineHeight: 16 },
  keyBlock: { marginBottom: 16 },
  keyLabel: { fontSize: 15, fontWeight: 'bold' },
  keyInput: { borderWidth: 1, borderColor: '#ccc', borderRadius: 8, marginTop: 8, paddingHorizontal: 10, paddingVertical: 9, fontSize: 14, backgroundColor: '#fafafa' },
  bellButton: { paddingVertical: 6, paddingHorizontal: 8, borderRadius: 8, backgroundColor: '#e9edef' },
  bellButtonText: { fontSize: 17 },
  notifRow: { flexDirection: 'row', alignItems: 'center' },
  notifHint: { fontSize: 12, color: 'gray', marginTop: 3, lineHeight: 16, paddingRight: 10 },
  modalInput: { borderBottomWidth: 1, borderColor: '#ccc', marginBottom: 15, paddingVertical: 8, fontSize: 16 },
  modalButtons: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 10 }
});
