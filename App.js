import React, { useState, useEffect, useRef } from 'react';
import { View, Text, TextInput, Button, FlatList, StyleSheet, TouchableOpacity, SafeAreaView, KeyboardAvoidingView, Platform, ScrollView, Modal, Alert, Animated, LayoutAnimation, UIManager, Dimensions } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { initializeApp, getApps, getApp } from 'firebase/app';
import { getFirestore, collection, addDoc, onSnapshot, query, orderBy, limit, serverTimestamp, where, getDocs } from 'firebase/firestore';

if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

const BRAND_NAME = 'Naveed Tareen AI Team';
const DRAWER_WIDTH = Math.min(320, Dimensions.get('window').width * 0.85);

// Account-based agent roster. Each instance has its own id, its own saved
// API key (AsyncStorage key `aihub_key_<id>`) and its own private chat.
const INITIAL_AGENTS = [
  { id: 'kyro', name: 'Kyro', handle: '@kyro', provider: 'anthropic', account: null, role: 'Claude — your lead AI agent', color: '#4f46e5', color2: '#8b5cf6', initials: 'K' },
  { id: 'gemini_plus', name: 'Gemini Plus', handle: '@geminiplus', provider: 'gemini', account: 'tareennaveedk@gmail.com', role: 'Gemini — Plus account', color: '#4285f4', color2: '#9b72cb', initials: 'G+' },
  { id: 'gemini_pro', name: 'Gemini Pro', handle: '@geminipro', provider: 'gemini', account: 'ktareenan@gmail.com', role: 'Gemini — Pro account', color: '#1a73e8', color2: '#9334e6', initials: 'GP' },
  { id: 'chatgpt', name: 'ChatGPT', handle: '@chatgpt', provider: 'openai', account: 'tareennaveedk@gmail.com', role: 'ChatGPT — OpenAI account', color: '#10a37f', color2: '#0b6e4f', initials: 'C' },
];

const PROVIDER_LABEL = {
  anthropic: 'Anthropic · Claude',
  gemini: 'Google · Gemini API',
  openai: 'OpenAI · ChatGPT',
};

const INITIAL_USER = { id: 'user_1', name: 'Naveed' };

const keyStorageId = (agentId) => `aihub_key_${agentId}`;

// ---------------------------------------------------------------------------
// Shared group room — Firebase / Firestore.
// The config is baked in on purpose: every install of the app connects to
// the SAME group room automatically (WhatsApp-style), no server setup screen.
// Only the GROUP chat ('main') syncs through Firestore; private agent chats
// stay local to the device.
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
    chatId: 'main',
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

// Build a clean, alternating user/assistant history (last ~10 messages)
// from one chat, in the voice of the agent that is about to reply.
function buildHistory(chatMessages, agent) {
  const raw = chatMessages
    .filter(m => !m.isNotice && !m.isError)
    .slice(-10)
    .map(m => {
      if (m.senderId === INITIAL_USER.id) return { role: 'user', text: m.text };
      if (m.senderId === agent.id) return { role: 'assistant', text: m.text };
      return { role: 'user', text: `${m.senderName}: ${m.text}` };
    });
  const merged = [];
  for (const turn of raw) {
    const last = merged[merged.length - 1];
    if (last && last.role === turn.role) last.text += '\n' + turn.text;
    else merged.push({ ...turn });
  }
  while (merged.length && merged[0].role === 'assistant') merged.shift();
  return merged;
}

async function readError(res, providerName) {
  const data = await res.json().catch(() => null);
  const msg = data?.error?.message || data?.error?.status || null;
  return new Error(msg ? `${providerName}: ${msg}` : `${providerName} error (HTTP ${res.status})`);
}

// One real API call per provider, using the agent instance's own key.
async function fetchAgentReply(agent, apiKey, history) {
  if (agent.provider === 'gemini') {
    const contents = history.map(t => ({
      role: t.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: t.text }],
    }));
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({ contents }),
    });
    if (!res.ok) throw await readError(res, 'Gemini');
    const data = await res.json();
    const text = (data?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim();
    if (!text) throw new Error('Gemini returned an empty response.');
    return text;
  }
  if (agent.provider === 'openai') {
    const messages = history.map(t => ({ role: t.role, content: t.text }));
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model: 'gpt-4o-mini', messages }),
    });
    if (!res.ok) throw await readError(res, 'OpenAI');
    const data = await res.json();
    const text = data?.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error('ChatGPT returned an empty response.');
    return text;
  }
  if (agent.provider === 'anthropic') {
    const messages = history.map(t => ({ role: t.role, content: t.text }));
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({ model: 'claude-sonnet-4-5', max_tokens: 1024, messages }),
    });
    if (!res.ok) throw await readError(res, 'Anthropic');
    const data = await res.json();
    const text = (data?.content || []).filter(b => b.type === 'text').map(b => b.text).join('').trim();
    if (!text) throw new Error('Kyro returned an empty response.');
    return text;
  }
  throw new Error('This agent is not connected to an AI provider yet.');
}

function AgentAvatar({ agent, size = 40, showDot = true }) {
  const innerSize = size - 5;
  return (
    <View style={{ width: size, height: size }}>
      <View style={{ position: 'absolute', right: 0, bottom: 0, width: size - 2, height: size - 2, borderRadius: size / 2, backgroundColor: agent.color2 }} />
      <View style={{ position: 'absolute', left: 0, top: 0, width: innerSize, height: innerSize, borderRadius: innerSize / 2, backgroundColor: agent.color, alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ color: 'white', fontWeight: 'bold', fontSize: Math.max(10, innerSize * (agent.initials.length > 1 ? 0.32 : 0.44)) }}>{agent.initials}</Text>
      </View>
      {showDot && (
        <View style={{ position: 'absolute', right: -1, bottom: -1, width: Math.max(9, size * 0.3), height: Math.max(9, size * 0.3), borderRadius: size * 0.15, backgroundColor: '#25d366', borderWidth: 2, borderColor: 'white' }} />
      )}
    </View>
  );
}

function TypingDots({ color = '#128c7e' }) {
  const dots = useRef([new Animated.Value(0.25), new Animated.Value(0.25), new Animated.Value(0.25)]).current;
  useEffect(() => {
    const anims = dots.map((d, i) => Animated.loop(
      Animated.sequence([
        Animated.delay(i * 150),
        Animated.timing(d, { toValue: 1, duration: 260, useNativeDriver: true }),
        Animated.timing(d, { toValue: 0.25, duration: 260, useNativeDriver: true }),
        Animated.delay((2 - i) * 150),
      ])
    ));
    anims.forEach(a => a.start());
    return () => anims.forEach(a => a.stop());
  }, [dots]);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 4 }}>
      {dots.map((d, i) => (
        <Animated.View key={i} style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: color, marginRight: i < 2 ? 5 : 0, opacity: d, transform: [{ scale: d }] }} />
      ))}
    </View>
  );
}

function MessageItem({ item, isMe, agent, labelColor }) {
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
  const bubbleStyle = item.isNotice ? styles.noticeMessage : item.isError ? styles.errorMessage : styles.botMessage;
  return (
    <Animated.View style={[styles.botRow, { opacity: anim, transform: [{ translateY }] }]}>
      {agent && <AgentAvatar agent={agent} size={30} showDot={false} />}
      <View style={[styles.messageBubble, bubbleStyle, { marginLeft: agent ? 8 : 0 }]}>
        <Text style={[styles.messageSender, { color: agent ? agent.color : (labelColor || '#555') }]}>{item.senderName}</Text>
        <Text style={[styles.messageText, item.isError && { color: '#7a1f1f' }]}>{item.text}</Text>
        <Text style={styles.messageTime}>{item.timestamp}</Text>
      </View>
    </Animated.View>
  );
}

export default function App() {
  const [agents, setAgents] = useState(INITIAL_AGENTS);
  const [activeChat, setActiveChat] = useState('main'); // 'main' or agent ID
  const [messages, setMessages] = useState([]);
  const [inputText, setInputText] = useState('');
  const [isAddAgentModalVisible, setAddAgentModalVisible] = useState(false);
  const [newAgentName, setNewAgentName] = useState('');
  const [newAgentEndpoint, setNewAgentEndpoint] = useState('');
  const [apiKeys, setApiKeys] = useState({});
  const [isSettingsVisible, setSettingsVisible] = useState(false);
  const [settingsDraft, setSettingsDraft] = useState({});
  const [typingAgents, setTypingAgents] = useState({}); // chatId -> [agentId]
  const [drawerVisible, setDrawerVisible] = useState(false);
  const drawerAnim = useRef(new Animated.Value(0)).current;
  const flatListRef = useRef(null);
  // Shared group room state.
  const [userName, setUserName] = useState(INITIAL_USER.name);
  const [clientId, setClientId] = useState(null);
  const [groupMessages, setGroupMessages] = useState([]);
  const [groupOnline, setGroupOnline] = useState(false);
  const clientIdRef = useRef(null);
  const userNameRef = useRef(INITIAL_USER.name);
  const apiKeysRef = useRef({});
  const agentsRef = useRef(INITIAL_AGENTS);
  const groupMessagesRef = useRef([]);
  const groupOnlineRef = useRef(false);
  const processedRef = useRef(new Set()); // group doc ids already considered for replies
  const firstSnapshotRef = useRef(true);
  const maybeRespondRef = useRef(null);

  // Load saved API keys (one per agent instance) from on-device storage.
  useEffect(() => {
    (async () => {
      try {
        const entries = await Promise.all(
          INITIAL_AGENTS.map(async a => [a.id, await AsyncStorage.getItem(keyStorageId(a.id))])
        );
        const loaded = {};
        entries.forEach(([id, v]) => { if (v) loaded[id] = v; });
        setApiKeys(loaded);
      } catch (e) { /* storage unavailable — keys simply stay unset */ }
    })();
  }, []);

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
      } catch (e) { /* storage unavailable — defaults stay in place */ }
    })();
  }, []);

  // Keep refs in sync for use inside the Firestore subscription callbacks.
  useEffect(() => { apiKeysRef.current = apiKeys; }, [apiKeys]);
  useEffect(() => { agentsRef.current = agents; }, [agents]);
  useEffect(() => { userNameRef.current = userName; }, [userName]);

  // Subscribe to the shared group room. Firestore becomes the source of
  // truth for the group chat; on error we simply stay in local-only mode.
  useEffect(() => {
    if (!db) { groupOnlineRef.current = false; setGroupOnline(false); return; }
    let unsub = null;
    try {
      const q = query(collection(db, GROUP_COLLECTION), orderBy('createdAt', 'desc'), limit(200));
      unsub = onSnapshot(q, (snap) => {
        groupOnlineRef.current = true;
        setGroupOnline(true);
        const msgs = snap.docs.map(d => fsDocToMessage(d, clientIdRef.current)).reverse();
        groupMessagesRef.current = msgs;
        setGroupMessages(msgs);
        if (firstSnapshotRef.current) {
          // Everything in the first snapshot is history — never reply to it.
          snap.docs.forEach(d => processedRef.current.add(d.id));
          firstSnapshotRef.current = false;
        } else {
          snap.docChanges().forEach(ch => {
            if (ch.type !== 'added' || processedRef.current.has(ch.doc.id)) return;
            processedRef.current.add(ch.doc.id);
            const data = ch.doc.data() || {};
            if (data.senderType === 'user' && maybeRespondRef.current) {
              maybeRespondRef.current(ch.doc.id, data);
            }
          });
        }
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

  const pushMessage = (msg) => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setMessages(prev => [...prev, { sortTs: Date.now(), ...msg }]);
  };

  const setTyping = (chatId, agentId, on) => {
    setTypingAgents(prev => {
      const list = prev[chatId] || [];
      const next = on ? [...list, agentId] : list.filter(id => id !== agentId);
      return { ...prev, [chatId]: next };
    });
  };

  const requestReply = async (agent, chatId, historySource) => {
    const stamp = () => new Date().toLocaleTimeString();
    if (!agent.provider) {
      pushMessage({
        id: `${Date.now()}-${agent.id}`, senderId: agent.id, senderName: agent.name,
        text: `${agent.name} is a custom agent and is not connected to an AI provider yet, so it cannot reply.`,
        chatId, timestamp: stamp(), isBot: true, isNotice: true,
      });
      return;
    }
    const apiKey = (apiKeys[agent.id] || '').trim();
    if (!apiKey) {
      pushMessage({
        id: `${Date.now()}-${agent.id}`, senderId: agent.id, senderName: agent.name,
        text: `No API key saved for ${agent.name} yet. Open the menu (top-left) → Settings and add the ${PROVIDER_LABEL[agent.provider]} key${agent.account ? ` for ${agent.account}` : ''} — then I can reply for real.`,
        chatId, timestamp: stamp(), isBot: true, isNotice: true,
      });
      return;
    }
    setTyping(chatId, agent.id, true);
    try {
      const history = buildHistory(historySource.filter(m => m.chatId === chatId), agent);
      const reply = await fetchAgentReply(agent, apiKey, history);
      pushMessage({
        id: `${Date.now()}-${agent.id}`, senderId: agent.id, senderName: agent.name,
        text: reply, chatId, timestamp: stamp(), isBot: true,
      });
    } catch (e) {
      const msg = (e && e.message ? e.message : 'Network error — please check your connection.').slice(0, 240);
      pushMessage({
        id: `${Date.now()}-${agent.id}`, senderId: agent.id, senderName: agent.name,
        text: `Something went wrong: ${msg}`, chatId, timestamp: stamp(), isBot: true, isError: true,
      });
    } finally {
      setTyping(chatId, agent.id, false);
    }
  };

  // Shared-group responder: a NEW user message arrived in the room (from
  // any device). This device answers a mentioned agent ONLY if it holds
  // that agent's key itself; otherwise it stays silent in the room.
  // Duplicate protection: a reply doc carries respondsTo = the triggering
  // doc id, and we check for an existing one before generating.
  const maybeRespondToGroupMessage = async (docId, data) => {
    if (!db) return;
    const lower = (data.text || '').toLowerCase();
    const mentioned = agentsRef.current.filter(a => a.provider && a.handle && lower.includes(a.handle));
    for (const agent of mentioned) {
      const apiKey = (apiKeysRef.current[agent.id] || '').trim();
      if (!apiKey) continue; // no key on THIS device — stay silent in the group
      try {
        const dupQ = query(
          collection(db, GROUP_COLLECTION),
          where('respondsTo', '==', docId),
          where('agentId', '==', agent.id),
          limit(1)
        );
        const dup = await getDocs(dupQ);
        if (!dup.empty) continue; // someone already answered as this agent
        setTyping('main', agent.id, true);
        const history = buildHistory(groupMessagesRef.current, agent);
        const reply = await fetchAgentReply(agent, apiKey, history);
        await addDoc(collection(db, GROUP_COLLECTION), {
          text: reply,
          sender: agent.name,
          senderType: 'agent',
          agentId: agent.id,
          clientId: clientIdRef.current || 'unknown',
          respondsTo: docId,
          createdAt: serverTimestamp(),
        });
      } catch (e) {
        // Reply failures stay local — never posted to the shared room.
        const msg = (e && e.message ? e.message : 'Network error — please check your connection.').slice(0, 240);
        pushMessage({
          id: `${Date.now()}-${agent.id}`, senderId: agent.id, senderName: agent.name,
          text: `Something went wrong: ${msg}`, chatId: 'main', timestamp: new Date().toLocaleTimeString(), isBot: true, isError: true, localOnly: true,
        });
      } finally {
        setTyping('main', agent.id, false);
      }
    }
  };
  maybeRespondRef.current = maybeRespondToGroupMessage;

  const sendLocal = (text) => {
    const newMessage = {
      id: Date.now().toString(),
      senderId: INITIAL_USER.id,
      senderName: userName,
      text,
      chatId: activeChat,
      timestamp: new Date().toLocaleTimeString(),
      sortTs: Date.now(),
    };

    const updated = [...messages, newMessage];
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setMessages(updated);
    setInputText('');

    // Route the reply: in the group Dashboard, every @mentioned agent
    // instance answers (@kyro, @geminiplus, @geminipro, @chatgpt, ...).
    // In a private chat, that chat's agent answers.
    let responders = [];
    if (activeChat === 'main') {
      const lower = text.toLowerCase();
      responders = agents.filter(a => a.handle && lower.includes(a.handle));
      if (!responders.length) return;
    } else {
      const a = agents.find(x => x.id === activeChat);
      if (a) responders = [a];
    }
    responders.forEach(agent => { requestReply(agent, activeChat, updated); });
  };

  const sendMessage = () => {
    const text = inputText.trim();
    if (!text) return;
    // Group chat while connected: write to Firestore — the subscription
    // delivers it back to every device, including this one. Agent replies
    // are handled by the subscription responder. If the write fails, fall
    // back to the local-only behaviour.
    if (activeChat === 'main' && db && groupOnlineRef.current) {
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
    sendLocal(text);
  };

  const addAgent = () => {
    if (!newAgentName.trim() || !newAgentEndpoint.trim()) {
        Alert.alert("Error", "Please fill in all fields.");
        return;
    }
    const newAgent = {
        id: newAgentName.toLowerCase().replace(/\s+/g, '_'),
        name: newAgentName,
        handle: '@' + newAgentName.toLowerCase().replace(/[^a-z0-9]/g, ''),
        provider: null,
        account: null,
        role: 'Custom Agent',
        api_endpoint: newAgentEndpoint,
        color: '#ff9800',
        color2: '#f57c00',
        initials: newAgentName.trim().split(/\s+/).slice(0, 2).map(w => w[0].toUpperCase()).join(''),
    };
    setAgents(prev => [...prev, newAgent]);
    setAddAgentModalVisible(false);
    setNewAgentName('');
    setNewAgentEndpoint('');
    Alert.alert("Success", `${newAgentName} added to contacts!`);
  };

  const openSettings = () => {
    const draft = { __userName: userName };
    agents.forEach(a => { if (a.provider) draft[a.id] = apiKeys[a.id] || ''; });
    setSettingsDraft(draft);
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
      const cleaned = {};
      for (const a of agents) {
        if (!a.provider) continue;
        const v = (settingsDraft[a.id] || '').trim();
        cleaned[a.id] = v;
        if (v) await AsyncStorage.setItem(keyStorageId(a.id), v);
        else await AsyncStorage.removeItem(keyStorageId(a.id));
      }
      setApiKeys(prev => ({ ...prev, ...cleaned }));
      setSettingsVisible(false);
      Alert.alert('Saved', 'API keys saved on this device.');
    } catch (e) {
      Alert.alert('Error', 'Could not save the keys on this device.');
    }
  };

  const selectChat = (chatId) => {
    setActiveChat(chatId);
    closeDrawer();
  };

  const insertMention = (agent) => {
    setInputText(prev => {
      const base = prev && !prev.endsWith(' ') ? prev + ' ' : prev;
      return `${base}${agent.handle} `;
    });
  };

  const getChatMessages = () => {
    if (activeChat !== 'main') return messages.filter(msg => msg.chatId === activeChat);
    // Group: Firestore messages are the source of truth; local entries are
    // local-only extras (offline sends, error bubbles) merged in by time.
    const local = messages.filter(msg => msg.chatId === 'main');
    if (!groupMessages.length) return local;
    const merged = [...groupMessages, ...local];
    merged.sort((a, b) => (a.sortTs || 0) - (b.sortTs || 0));
    return merged;
  };

  const activeAgent = agents.find(a => a.id === activeChat);
  const typingHere = (typingAgents[activeChat] || []).map(id => agents.find(a => a.id === id)).filter(Boolean);

  const lastMessageFor = (agentId) => {
    const own = [...messages, ...groupMessages].filter(m => m.senderId === agentId);
    if (!own.length) return null;
    own.sort((a, b) => (a.sortTs || 0) - (b.sortTs || 0));
    return own[own.length - 1].text.replace(/\s+/g, ' ').slice(0, 60);
  };

  const renderDashboardHome = () => (
    <View style={styles.homeWrap}>
      <View style={styles.welcomeCard}>
        <Text style={styles.welcomeTitle}>Welcome, {userName}</Text>
        <Text style={styles.welcomeText}>Your AI team is in one place. Mention any agent with its handle in this group, or tap a card to chat privately.</Text>
      </View>
      {agents.map(agent => {
        const preview = lastMessageFor(agent.id);
        return (
          <TouchableOpacity key={agent.id} style={styles.agentCard} onPress={() => selectChat(agent.id)}>
            <AgentAvatar agent={agent} size={48} />
            <View style={{ flex: 1, marginLeft: 12 }}>
              <Text style={styles.agentCardName}>{agent.name}</Text>
              <Text style={styles.agentCardRole}>{agent.role}</Text>
              <Text style={styles.agentCardPreview} numberOfLines={1}>{preview ? preview : `Say hello — or use ${agent.handle} here`}</Text>
            </View>
            <Text style={[styles.handleChip, { color: agent.color }]}>{agent.handle}</Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );

  const renderTypingFooter = () => {
    if (!typingHere.length) return null;
    return (
      <View>
        {typingHere.map(agent => (
          <View key={agent.id} style={styles.botRow}>
            <AgentAvatar agent={agent} size={30} showDot={false} />
            <View style={[styles.messageBubble, styles.botMessage, { marginLeft: 8 }]}>
              <Text style={[styles.messageSender, { color: agent.color }]}>{agent.name}</Text>
              <TypingDots color={agent.color} />
            </View>
          </View>
        ))}
      </View>
    );
  };

  const renderMessage = ({ item }) => {
    // In the shared group: my own messages (same clientId) go right/green;
    // other people's user messages go left/white with a coloured name
    // label; agent messages go left with their avatar, as before.
    const isMe = item.fromFirestore
      ? (item.clientId != null && clientId != null && item.clientId === clientId)
      : item.senderId === INITIAL_USER.id;
    const agent = agents.find(a => a.id === item.senderId) || (item.isBot ? { name: item.senderName, color: '#888888', color2: '#aaaaaa', initials: (item.senderName || '?').slice(0, 1).toUpperCase() } : null);
    const labelColor = !agent && item.senderName ? nameColor(item.senderName) : null;
    return <MessageItem item={item} isMe={isMe} agent={agent} labelColor={labelColor} />;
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

      {/* Current chat bar */}
      <View style={styles.chatHeader}>
        {activeChat === 'main' ? (
          <>
            <View style={styles.groupAvatar}><Text style={styles.groupAvatarText}>NT</Text></View>
            <View style={{ marginLeft: 10 }}>
              <Text style={styles.chatHeaderText}>Main Dashboard</Text>
              <Text style={styles.chatHeaderSub}>Group chat · {agents.length} agents{!groupOnline ? ' · offline — local only' : ''}</Text>
            </View>
          </>
        ) : activeAgent ? (
          <>
            <AgentAvatar agent={activeAgent} size={38} />
            <View style={{ marginLeft: 10 }}>
              <Text style={styles.chatHeaderText}>{activeAgent.name}</Text>
              <Text style={styles.chatHeaderSub}>
                {typingHere.length ? 'typing…' : activeAgent.provider && !apiKeys[activeAgent.id] ? 'No API key — add it in Settings' : 'Online'}
              </Text>
            </View>
          </>
        ) : null}
      </View>

      <KeyboardAvoidingView style={styles.chatArea} behavior={Platform.OS === 'ios' ? 'padding' : null}>
        <FlatList
          ref={flatListRef}
          data={getChatMessages()}
          renderItem={renderMessage}
          keyExtractor={item => item.id}
          contentContainerStyle={styles.messageList}
          ListHeaderComponent={activeChat === 'main' ? renderDashboardHome : null}
          ListFooterComponent={renderTypingFooter}
          onContentSizeChange={() => { if (flatListRef.current) flatListRef.current.scrollToEnd({ animated: true }); }}
        />

        {activeChat === 'main' && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipsBar} contentContainerStyle={styles.chipsContent}>
            {agents.map(agent => (
              <TouchableOpacity key={agent.id} style={styles.chip} onPress={() => insertMention(agent)}>
                <View style={[styles.chipDot, { backgroundColor: agent.color }]} />
                <Text style={styles.chipText}>Ask {agent.handle}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        )}

        <View style={styles.inputContainer}>
          <TextInput
            style={styles.textInput}
            value={inputText}
            onChangeText={setInputText}
            placeholder={activeChat === 'main' ? 'Message Group (use @Name)' : 'Message...'}
            onSubmitEditing={sendMessage}
          />
          <TouchableOpacity onPress={sendMessage} style={styles.sendButton}>
            <Text style={styles.sendButtonText}>Send</Text>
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
                <View style={styles.userAvatar}><Text style={styles.userAvatarText}>N</Text></View>
                <View style={{ marginLeft: 10 }}>
                  <Text style={styles.drawerUserName}>{userName}</Text>
                  <Text style={styles.drawerUserSub}>Team owner</Text>
                </View>
              </View>
            </View>
            <ScrollView>
              <TouchableOpacity
                style={[styles.drawerItem, activeChat === 'main' && styles.drawerItemActive]}
                onPress={() => selectChat('main')}
              >
                <View style={styles.groupAvatar}><Text style={styles.groupAvatarText}>NT</Text></View>
                <View style={{ marginLeft: 12 }}>
                  <Text style={styles.contactName}>Dashboard (Group)</Text>
                  <Text style={styles.drawerItemSub}>Everyone in one chat</Text>
                </View>
              </TouchableOpacity>

              <Text style={styles.sidebarSectionTitle}>Agents</Text>
              {agents.map(agent => (
                <TouchableOpacity
                  key={agent.id}
                  style={[styles.drawerItem, activeChat === agent.id && styles.drawerItemActive]}
                  onPress={() => selectChat(agent.id)}
                >
                  <AgentAvatar agent={agent} size={42} />
                  <View style={{ marginLeft: 12, flex: 1 }}>
                    <Text style={styles.contactName}>{agent.name}</Text>
                    <Text style={styles.drawerItemSub}>{agent.handle}{agent.account ? ` · ${agent.account}` : ''}</Text>
                  </View>
                </TouchableOpacity>
              ))}

              <View style={styles.drawerDivider} />
              <TouchableOpacity style={styles.drawerItem} onPress={() => { closeDrawer(); openSettings(); }}>
                <Text style={styles.drawerIcon}>⚙</Text>
                <View style={{ marginLeft: 12 }}>
                  <Text style={styles.contactName}>Settings</Text>
                  <Text style={styles.drawerItemSub}>API keys for each agent</Text>
                </View>
              </TouchableOpacity>
              <TouchableOpacity style={styles.drawerItem} onPress={() => { closeDrawer(); setAddAgentModalVisible(true); }}>
                <Text style={styles.drawerIcon}>＋</Text>
                <View style={{ marginLeft: 12 }}>
                  <Text style={styles.contactName}>Add Agent</Text>
                  <Text style={styles.drawerItemSub}>Add a custom agent</Text>
                </View>
              </TouchableOpacity>
            </ScrollView>
          </Animated.View>
        </View>
      )}

      {/* Settings — one API key field per agent instance */}
      <Modal visible={isSettingsVisible} animationType="slide" transparent={true}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { maxHeight: '88%' }]}>
            <Text style={styles.modalTitle}>Settings — API Keys</Text>
            <Text style={styles.settingsNote}>Keys are stored only on this device and are sent directly to each provider. Nothing is hard-coded in the app.</Text>
            <ScrollView>
              <View style={styles.keyBlock}>
                <Text style={styles.keyLabel}>Your name</Text>
                <Text style={styles.keySubLabel}>Shown as your sender name in the shared group chat</Text>
                <TextInput
                  style={styles.keyInput}
                  placeholder="Your name"
                  value={settingsDraft.__userName || ''}
                  onChangeText={t => setSettingsDraft(prev => ({ ...prev, __userName: t }))}
                  autoCapitalize="words"
                  autoCorrect={false}
                />
              </View>
              {agents.filter(a => a.provider).map(agent => (
                <View key={agent.id} style={styles.keyBlock}>
                  <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                    <AgentAvatar agent={agent} size={30} showDot={false} />
                    <View style={{ marginLeft: 8 }}>
                      <Text style={styles.keyLabel}>{agent.name}</Text>
                      <Text style={styles.keySubLabel}>{agent.account ? agent.account : PROVIDER_LABEL[agent.provider]}</Text>
                    </View>
                  </View>
                  <TextInput
                    style={styles.keyInput}
                    placeholder={`Paste ${agent.name} API key`}
                    value={settingsDraft[agent.id] || ''}
                    onChangeText={t => setSettingsDraft(prev => ({ ...prev, [agent.id]: t }))}
                    secureTextEntry
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                </View>
              ))}
            </ScrollView>
            <View style={styles.modalButtons}>
              <Button title="Cancel" color="gray" onPress={() => setSettingsVisible(false)} />
              <Button title="Save Keys" onPress={saveSettings} />
            </View>
          </View>
        </View>
      </Modal>

      {/* Add Agent Modal */}
      <Modal visible={isAddAgentModalVisible} animationType="slide" transparent={true}>
        <View style={styles.modalOverlay}>
            <View style={styles.modalContent}>
                <Text style={styles.modalTitle}>Add New AI Agent</Text>
                <TextInput
                    style={styles.modalInput}
                    placeholder="Agent Name (e.g., DataBot)"
                    value={newAgentName}
                    onChangeText={setNewAgentName}
                />
                 <TextInput
                    style={styles.modalInput}
                    placeholder="API Endpoint URL"
                    value={newAgentEndpoint}
                    onChangeText={setNewAgentEndpoint}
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
  container: { flex: 1, backgroundColor: '#f0f2f5' },
  header: { paddingHorizontal: 14, paddingVertical: 12, backgroundColor: '#075e54', flexDirection: 'row', alignItems: 'center', overflow: 'hidden' },
  headerCircle: { position: 'absolute', right: -30, top: -45, width: 130, height: 130, borderRadius: 65, backgroundColor: 'rgba(255,255,255,0.07)' },
  headerAccent: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 3, backgroundColor: '#128c7e' },
  headerTitle: { color: 'white', fontSize: 18, fontWeight: 'bold' },
  headerSubtitle: { color: 'rgba(255,255,255,0.75)', fontSize: 11, marginTop: 1 },
  menuButton: { paddingVertical: 6, paddingHorizontal: 8, marginRight: 8, backgroundColor: 'rgba(255,255,255,0.15)', borderRadius: 8 },
  menuButtonText: { color: 'white', fontSize: 18, fontWeight: 'bold' },
  addButton: { padding: 8, backgroundColor: 'rgba(255,255,255,0.2)', borderRadius: 8 },
  addButtonText: { color: 'white', fontWeight: 'bold' },
  chatArea: { flex: 1, backgroundColor: '#ece5dd' },
  chatHeader: { paddingHorizontal: 14, paddingVertical: 9, backgroundColor: '#f7f7f7', borderBottomWidth: 1, borderColor: '#ddd', flexDirection: 'row', alignItems: 'center' },
  chatHeaderText: { fontSize: 16, fontWeight: 'bold' },
  chatHeaderSub: { fontSize: 12, color: '#128c7e', marginTop: 1 },
  groupAvatar: { width: 38, height: 38, borderRadius: 19, backgroundColor: '#075e54', alignItems: 'center', justifyContent: 'center' },
  groupAvatarText: { color: 'white', fontWeight: 'bold', fontSize: 13 },
  messageList: { padding: 14 },
  botRow: { flexDirection: 'row', alignItems: 'flex-end', marginBottom: 10, paddingRight: 40 },
  myRow: { alignItems: 'flex-end', marginBottom: 10 },
  messageBubble: { maxWidth: '82%', paddingHorizontal: 12, paddingVertical: 9, borderRadius: 16, shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.12, shadowRadius: 2, elevation: 2 },
  myMessage: { backgroundColor: '#dcf8c6', borderBottomRightRadius: 4 },
  botMessage: { backgroundColor: 'white', borderBottomLeftRadius: 4 },
  noticeMessage: { backgroundColor: '#fff8e1', borderBottomLeftRadius: 4, borderWidth: 1, borderColor: '#ffe082' },
  errorMessage: { backgroundColor: '#fdecea', borderBottomLeftRadius: 4, borderWidth: 1, borderColor: '#f5c6c0' },
  messageSender: { fontSize: 12, fontWeight: 'bold', marginBottom: 2 },
  messageText: { fontSize: 15 },
  messageTime: { fontSize: 10, color: 'gray', alignSelf: 'flex-end', marginTop: 5 },
  homeWrap: { marginBottom: 6 },
  welcomeCard: { backgroundColor: '#075e54', borderRadius: 14, padding: 16, marginBottom: 12, shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.15, shadowRadius: 3, elevation: 3 },
  welcomeTitle: { color: 'white', fontSize: 18, fontWeight: 'bold', marginBottom: 4 },
  welcomeText: { color: 'rgba(255,255,255,0.85)', fontSize: 13, lineHeight: 18 },
  agentCard: { backgroundColor: 'white', borderRadius: 14, padding: 12, marginBottom: 10, flexDirection: 'row', alignItems: 'center', shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.1, shadowRadius: 2, elevation: 2 },
  agentCardName: { fontSize: 16, fontWeight: 'bold' },
  agentCardRole: { fontSize: 12, color: 'gray', marginTop: 1 },
  agentCardPreview: { fontSize: 12, color: '#128c7e', marginTop: 3 },
  handleChip: { fontSize: 12, fontWeight: 'bold' },
  chipsBar: { backgroundColor: '#f0f0f0', maxHeight: 46 },
  chipsContent: { paddingHorizontal: 10, paddingVertical: 7, alignItems: 'center' },
  chip: { flexDirection: 'row', alignItems: 'center', backgroundColor: 'white', borderWidth: 1, borderColor: '#ddd', borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6, marginRight: 8 },
  chipDot: { width: 8, height: 8, borderRadius: 4, marginRight: 6 },
  chipText: { fontSize: 13, color: '#333' },
  inputContainer: { flexDirection: 'row', padding: 10, backgroundColor: '#f0f0f0', alignItems: 'center' },
  textInput: { flex: 1, backgroundColor: 'white', borderRadius: 20, paddingHorizontal: 15, paddingVertical: 10, marginRight: 10 },
  sendButton: { backgroundColor: '#128c7e', borderRadius: 20, paddingHorizontal: 20, paddingVertical: 10 },
  sendButtonText: { color: 'white', fontWeight: 'bold' },
  drawerRoot: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, zIndex: 50 },
  backdrop: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: '#000' },
  drawer: { position: 'absolute', top: 0, bottom: 0, left: 0, width: DRAWER_WIDTH, backgroundColor: 'white', shadowColor: '#000', shadowOffset: { width: 2, height: 0 }, shadowOpacity: 0.25, shadowRadius: 6, elevation: 8 },
  drawerHeader: { backgroundColor: '#075e54', padding: 16, paddingTop: 22 },
  drawerBrand: { color: 'white', fontSize: 17, fontWeight: 'bold' },
  drawerBrandSub: { color: 'rgba(255,255,255,0.75)', fontSize: 11, marginTop: 2 },
  drawerUserRow: { flexDirection: 'row', alignItems: 'center', marginTop: 14 },
  userAvatar: { width: 36, height: 36, borderRadius: 18, backgroundColor: '#128c7e', alignItems: 'center', justifyContent: 'center' },
  userAvatarText: { color: 'white', fontWeight: 'bold', fontSize: 15 },
  drawerUserName: { color: 'white', fontSize: 15, fontWeight: 'bold' },
  drawerUserSub: { color: 'rgba(255,255,255,0.7)', fontSize: 11 },
  drawerItem: { paddingHorizontal: 14, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', borderBottomWidth: 1, borderColor: '#f2f2f2' },
  drawerItemActive: { backgroundColor: '#e9edef' },
  drawerItemSub: { fontSize: 11, color: 'gray', marginTop: 1 },
  drawerIcon: { fontSize: 20, color: '#075e54', width: 38, textAlign: 'center' },
  drawerDivider: { height: 8, backgroundColor: '#f0f2f5' },
  sidebarSectionTitle: { paddingHorizontal: 14, paddingTop: 12, paddingBottom: 4, fontSize: 12, color: 'gray', fontWeight: 'bold' },
  contactName: { fontSize: 16 },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', alignItems: 'center' },
  modalContent: { width: '86%', backgroundColor: 'white', padding: 20, borderRadius: 12 },
  modalTitle: { fontSize: 18, fontWeight: 'bold', marginBottom: 10 },
  settingsNote: { fontSize: 12, color: 'gray', marginBottom: 12, lineHeight: 16 },
  keyBlock: { marginBottom: 16 },
  keyLabel: { fontSize: 15, fontWeight: 'bold' },
  keySubLabel: { fontSize: 11, color: 'gray', marginTop: 1 },
  keyInput: { borderWidth: 1, borderColor: '#ccc', borderRadius: 8, marginTop: 8, paddingHorizontal: 10, paddingVertical: 9, fontSize: 14, backgroundColor: '#fafafa' },
  modalInput: { borderBottomWidth: 1, borderColor: '#ccc', marginBottom: 15, paddingVertical: 8, fontSize: 16 },
  modalButtons: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 10 }
});
