import React, { useState } from 'react';
import { View, Text, TextInput, Button, FlatList, StyleSheet, TouchableOpacity, SafeAreaView, KeyboardAvoidingView, Platform, ScrollView, Modal, Alert } from 'react-native';

const INITIAL_AGENTS = [
  { id: 'gemini', name: 'Gemini', role: 'AI Assistant', api_endpoint: 'https://api.gemini.example.com', color: '#10a37f' },
  { id: 'chatgpt', name: 'ChatGPT', role: 'AI Assistant', api_endpoint: 'https://api.openai.com', color: '#4aa181' },
  { id: 'kyro', name: 'Kyro', role: 'Muse Agent', api_endpoint: 'https://api.muse.example.com', color: '#6366f1' },
];

const INITIAL_USER = { id: 'user_1', name: 'Naveed' };

export default function App() {
  const [agents, setAgents] = useState(INITIAL_AGENTS);
  const [activeChat, setActiveChat] = useState('main'); // 'main' or agent ID
  const [messages, setMessages] = useState([]);
  const [inputText, setInputText] = useState('');
  const [isAddAgentModalVisible, setAddAgentModalVisible] = useState(false);
  const [newAgentName, setNewAgentName] = useState('');
  const [newAgentEndpoint, setNewAgentEndpoint] = useState('');

  const sendMessage = () => {
    if (!inputText.trim()) return;

    const newMessage = {
      id: Date.now().toString(),
      senderId: INITIAL_USER.id,
      senderName: INITIAL_USER.name,
      text: inputText,
      chatId: activeChat,
      timestamp: new Date().toLocaleTimeString(),
    };

    setMessages(prev => [...prev, newMessage]);
    setInputText('');

    // --- SIMULATED AI RESPONSE (Backend Logic Placeholder) ---
    // In a real app, this is where you'd send `newMessage` to your Node.js backend.
    // The backend would then route it to Gemini, ChatGPT, or Kyro based on `activeChat` or @mentions.
    setTimeout(() => {
        let responderId = activeChat;
        if (activeChat === 'main') {
            // Very basic mention simulation for main chat
            if (newMessage.text.toLowerCase().includes('@gemini')) responderId = 'gemini';
            else if (newMessage.text.toLowerCase().includes('@kyro')) responderId = 'kyro';
            else return; // No specific AI mentioned in main chat
        }

        const responder = agents.find(a => a.id === responderId);
        if (responder) {
            const botResponse = {
                id: (Date.now() + 1).toString(),
                senderId: responder.id,
                senderName: responder.name,
                text: `[Simulated response from ${responder.name} to: "${newMessage.text}"]`,
                chatId: activeChat,
                timestamp: new Date().toLocaleTimeString(),
                isBot: true,
                color: responder.color
            };
            setMessages(prev => [...prev, botResponse]);
        }
    }, 1000);
  };

  const addAgent = () => {
    if (!newAgentName.trim() || !newAgentEndpoint.trim()) {
        Alert.alert("Error", "Please fill in all fields.");
        return;
    }
    const newAgent = {
        id: newAgentName.toLowerCase().replace(/\s+/g, '_'),
        name: newAgentName,
        role: 'Custom Agent',
        api_endpoint: newAgentEndpoint,
        color: '#ff9800'
    };
    setAgents(prev => [...prev, newAgent]);
    setAddAgentModalVisible(false);
    setNewAgentName('');
    setNewAgentEndpoint('');
    Alert.alert("Success", `${newAgentName} added to contacts!`);
  };

  const getChatMessages = () => {
    return messages.filter(msg => msg.chatId === activeChat);
  };

  const renderMessage = ({ item }) => {
    const isMe = item.senderId === INITIAL_USER.id;
    return (
      <View style={[styles.messageBubble, isMe ? styles.myMessage : styles.botMessage, !isMe && { borderLeftColor: item.color, borderLeftWidth: 4 }]}>
        {!isMe && <Text style={[styles.messageSender, { color: item.color }]}>{item.senderName}</Text>}
        <Text style={styles.messageText}>{item.text}</Text>
        <Text style={styles.messageTime}>{item.timestamp}</Text>
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>AI Hub</Text>
        <TouchableOpacity onPress={() => setAddAgentModalVisible(true)} style={styles.addButton}>
          <Text style={styles.addButtonText}>+ Agent</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.mainLayout}>
        {/* Sidebar / Contacts List */}
        <View style={styles.sidebar}>
          <ScrollView>
             <TouchableOpacity
              style={[styles.contactItem, activeChat === 'main' && styles.activeContact]}
              onPress={() => setActiveChat('main')}
            >
              <Text style={styles.contactName}>Dashboard (Group)</Text>
            </TouchableOpacity>

            <Text style={styles.sidebarSectionTitle}>Agents</Text>
            {agents.map(agent => (
              <TouchableOpacity
                key={agent.id}
                style={[styles.contactItem, activeChat === agent.id && styles.activeContact]}
                onPress={() => setActiveChat(agent.id)}
              >
                <View style={[styles.agentAvatar, { backgroundColor: agent.color }]} />
                <Text style={styles.contactName}>{agent.name}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>

        {/* Chat Area */}
        <KeyboardAvoidingView style={styles.chatArea} behavior={Platform.OS === 'ios' ? 'padding' : null}>
           <View style={styles.chatHeader}>
              <Text style={styles.chatHeaderText}>
                  {activeChat === 'main' ? 'Main Dashboard' : agents.find(a => a.id === activeChat)?.name + ' (Private)'}
              </Text>
           </View>

          <FlatList
            data={getChatMessages()}
            renderItem={renderMessage}
            keyExtractor={item => item.id}
            contentContainerStyle={styles.messageList}
          />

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
      </View>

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
  header: { padding: 15, backgroundColor: '#075e54', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  headerTitle: { color: 'white', fontSize: 20, fontWeight: 'bold' },
  addButton: { padding: 8, backgroundColor: 'rgba(255,255,255,0.2)', borderRadius: 5 },
  addButtonText: { color: 'white', fontWeight: 'bold' },
  mainLayout: { flex: 1, flexDirection: 'row' },
  sidebar: { width: '30%', backgroundColor: 'white', borderRightWidth: 1, borderColor: '#ddd' },
  sidebarSectionTitle: { padding: 10, fontSize: 12, color: 'gray', fontWeight: 'bold', marginTop: 10 },
  contactItem: { padding: 15, borderBottomWidth: 1, borderColor: '#eee', flexDirection: 'row', alignItems: 'center' },
  activeContact: { backgroundColor: '#e9edef' },
  contactName: { fontSize: 16 },
  agentAvatar: { width: 12, height: 12, borderRadius: 6, marginRight: 10 },
  chatArea: { flex: 1, backgroundColor: '#efe7dd' },
  chatHeader: { padding: 15, backgroundColor: '#eee', borderBottomWidth: 1, borderColor: '#ddd' },
  chatHeaderText: { fontSize: 16, fontWeight: 'bold' },
  messageList: { padding: 15 },
  messageBubble: { maxWidth: '80%', padding: 10, borderRadius: 10, marginBottom: 10 },
  myMessage: { alignSelf: 'flex-end', backgroundColor: '#dcf8c6' },
  botMessage: { alignSelf: 'flex-start', backgroundColor: 'white' },
  messageSender: { fontSize: 12, fontWeight: 'bold', marginBottom: 2 },
  messageText: { fontSize: 15 },
  messageTime: { fontSize: 10, color: 'gray', alignSelf: 'flex-end', marginTop: 5 },
  inputContainer: { flexDirection: 'row', padding: 10, backgroundColor: '#f0f0f0', alignItems: 'center' },
  textInput: { flex: 1, backgroundColor: 'white', borderRadius: 20, paddingHorizontal: 15, paddingVertical: 10, marginRight: 10 },
  sendButton: { backgroundColor: '#128c7e', borderRadius: 20, paddingHorizontal: 20, paddingVertical: 10 },
  sendButtonText: { color: 'white', fontWeight: 'bold' },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', alignItems: 'center' },
  modalContent: { width: '80%', backgroundColor: 'white', padding: 20, borderRadius: 10 },
  modalTitle: { fontSize: 18, fontWeight: 'bold', marginBottom: 15 },
  modalInput: { borderBottomWidth: 1, borderColor: '#ccc', marginBottom: 15, paddingVertical: 8, fontSize: 16 },
  modalButtons: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 10 }
});
