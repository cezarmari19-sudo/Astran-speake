import React, { useEffect, useState, useRef, useCallback } from 'react';
import {
  View, Text, FlatList, TextInput,
  TouchableOpacity, StyleSheet, KeyboardAvoidingView, Platform
} from 'react-native';
import { sendMessage, connectWebSocket, ApiValidationError, ApiRequestError } from '../servicii/api';
import { getIdentity, getMessages, saveMessages } from '../servicii/stocare';
import { encryptMessage, decryptMessage, DecryptionError } from '../servicii/crypto';
import { useTranslation } from '../i18n';

// ─── Constante de domeniu ──────────────────────────────────────────
const MESSAGE_STATUS = Object.freeze({
  SENDING: 'sending',
  SENT: 'sent',
  FAILED: 'failed',
});

const WS_FRAME_TYPE = Object.freeze({
  MESSAGE: 'message',
  ACK: 'ack',
  PONG: 'pong',
  ERROR: 'error',
});

/**
 * Generator de id local pentru mesaje afișate în UI (nu se confundă cu
 * full_id/display_id de identitate). Contor monoton pe lângă timestamp,
 * ca două mesaje trimise în aceeași milisecundă să nu producă chei React
 * duplicate.
 */
let localMessageCounter = 0;
const createLocalMessageId = () => {
  localMessageCounter += 1;
  return `${Date.now()}-${localMessageCounter}`;
};

/**
 * Construiește un mesaj de sistem (nu de la interlocutor, nu de la mine)
 * — folosit pentru a semnala vizibil eșecuri de decriptare, în loc să
 * afișeze text corupt sau să piardă mesajul silențios.
 */
const createSystemMessage = (text) => ({
  id: createLocalMessageId(),
  text,
  from: 'system',
  status: MESSAGE_STATUS.SENT,
});

/**
 * Hook dedicat conexiunii WebSocket + decriptării mesajelor primite (SRP).
 * Separat de componenta ChatScreen: gestionarea ciclului de viață al
 * conexiunii și criptografia asociată nu au legătură cu randarea UI —
 * separarea permite testarea logicii de conexiune izolat, cu un
 * WebSocket mockuit, fără a monta componenta React.
 */
function useChatConnection({ myFullId, myUsername, contactPublicKey, myPrivateKey, onMessageReceived, t }) {
  const wsRef = useRef(null);

  useEffect(() => {
    if (!myFullId || !myUsername) return undefined;

    let isActive = true;

    const handleIncomingFrame = async (frame) => {
      if (!isActive) return;

      // Discriminăm explicit tipul de frame: serverul trimite și ack/pong
      // pe același socket — tratarea implicită "orice frame cu payload e
      // mesaj de chat" ar fi un bug latent de îndată ce alt tip de frame
      // ajunge să conțină accidental un câmp cu acel nume.
      if (frame.type !== WS_FRAME_TYPE.MESSAGE) return;

      const encryptedPayload = frame.payload;
      if (!encryptedPayload) return;

      try {
        const decrypted = decryptMessage(encryptedPayload, contactPublicKey, myPrivateKey);
        onMessageReceived({
          id: createLocalMessageId(),
          text: decrypted,
          from: 'them',
          status: MESSAGE_STATUS.SENT,
        });
      } catch (e) {
        // Decriptare eșuată — NU aruncăm mai departe (ar crăpa handler-ul
        // WS pentru toate mesajele viitoare); afișăm explicit un mesaj de
        // sistem, tradus, ca eșecul să fie vizibil, nu tăcut.
        console.error('Decriptare eșuată pentru mesaj primit:', e);
        onMessageReceived(createSystemMessage(t('chat.decryptionFailedMessage')));
      }
    };

    try {
      wsRef.current = connectWebSocket({
        fullId: myFullId,
        username: myUsername,
        onMessage: handleIncomingFrame,
        onError: (err) => console.error('WS error:', err),
        onClose: (e) => console.log('WS închis, cod:', e.code),
      });
    } catch (e) {
      console.error('Nu s-a putut deschide conexiunea WebSocket:', e);
    }

    return () => {
      isActive = false;
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [myFullId, myUsername, contactPublicKey, myPrivateKey, onMessageReceived, t]);

  return wsRef;
}

export default function ChatScreen({ route, navigation }) {
  const { contact } = route.params;
  const { t } = useTranslation();
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState('');
  const [identity, setIdentity] = useState(null); // { fullId, username, privateKey }
  const listRef = useRef(null);

  const appendMessage = useCallback((msg) => {
    setMessages((prev) => {
      const updated = [...prev, msg];
      saveMessages(contact.id, updated).catch((e) =>
        console.error('Nu s-au putut salva mesajele local:', e)
      );
      return updated;
    });
  }, [contact.id]);

  useEffect(() => {
    // Titlul header-ului rămâne username-ul/id-ul contactului — DATE, nu
    // text de interfață — deci nu trece prin t(). Corect conform cerinței:
    // numele și codurile nu se traduc niciodată.
    navigation.setOptions({ title: contact.username || contact.id });
  }, [navigation, contact.username, contact.id]);

  useEffect(() => {
    let isMounted = true;

    const loadInitialData = async () => {
      try {
        const { fullId, username, privateKey } = await getIdentity();
        const saved = await getMessages(contact.id);
        if (!isMounted) return;
        setIdentity({ fullId, username, privateKey });
        setMessages(saved);
      } catch (e) {
        console.error('Eroare la încărcarea identității/mesajelor:', e);
        if (isMounted) {
          setMessages([createSystemMessage(t('chat.loadErrorMessage'))]);
        }
      }
    };

    loadInitialData();
    return () => { isMounted = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contact.id]);

  useChatConnection({
    myFullId: identity?.fullId,
    myUsername: identity?.username,
    contactPublicKey: contact.publicKey,
    myPrivateKey: identity?.privateKey,
    onMessageReceived: appendMessage,
    t,
  });

  /**
   * Actualizează starea (sending/sent/failed) a unui mesaj local specific.
   * Extras ca funcție dedicată (DRY): folosit atât la succesul cât și la
   * eșecul trimiterii.
   */
  const updateMessageStatus = useCallback((localId, status) => {
    setMessages((prev) => {
      const updated = prev.map((m) => (m.id === localId ? { ...m, status } : m));
      saveMessages(contact.id, updated).catch(() => {});
      return updated;
    });
  }, [contact.id]);

  const performSend = useCallback(async (plainText, localId) => {
    if (!identity) return;

    try {
      const encrypted = encryptMessage(plainText, contact.publicKey, identity.privateKey);
      await sendMessage({
        senderId: identity.fullId,
        senderUsername: identity.username,
        recipientId: contact.fullId,
        encryptedPayload: encrypted,
      });
      updateMessageStatus(localId, MESSAGE_STATUS.SENT);
    } catch (e) {
      console.error('Trimitere eșuată:', e);
      updateMessageStatus(localId, MESSAGE_STATUS.FAILED);

      const reason =
        e instanceof ApiValidationError ? 'date invalide' :
        e instanceof ApiRequestError ? e.message :
        'probleme de conexiune';
      console.warn(`Mesaj ${localId} marcat FAILED: ${reason}`);
    }
  }, [identity, contact.publicKey, contact.fullId, updateMessageStatus]);

  const send = useCallback(() => {
    const trimmed = text.trim();
    if (!trimmed || !identity) return;

    const localId = createLocalMessageId();
    const optimisticMessage = {
      id: localId,
      text: trimmed,
      from: 'me',
      status: MESSAGE_STATUS.SENDING,
    };

    setMessages((prev) => {
      const updated = [...prev, optimisticMessage];
      saveMessages(contact.id, updated).catch(() => {});
      return updated;
    });
    setText('');
    listRef.current?.scrollToEnd();

    // Fire-and-forget intenționat: UI-ul e deja actualizat optimist;
    // rezultatul se reflectă asincron prin updateMessageStatus.
    performSend(trimmed, localId);
  }, [text, identity, contact.id, performSend]);

  const retrySend = useCallback((message) => {
    updateMessageStatus(message.id, MESSAGE_STATUS.SENDING);
    performSend(message.text, message.id);
  }, [performSend, updateMessageStatus]);

  const keyExtractor = useCallback((item) => item.id, []);

  const renderItem = useCallback(({ item }) => {
    if (item.from === 'system') {
      return (
        <View style={styles.systemBubble}>
          <Text style={styles.systemText}>{item.text}</Text>
        </View>
      );
    }

    const isMine = item.from === 'me';
    return (
      <TouchableOpacity
        activeOpacity={item.status === MESSAGE_STATUS.FAILED ? 0.6 : 1}
        onPress={() => item.status === MESSAGE_STATUS.FAILED && retrySend(item)}
        style={[styles.bubble, isMine ? styles.me : styles.them]}
      >
        <Text style={styles.bubbleText}>{item.text}</Text>
        {isMine && item.status === MESSAGE_STATUS.SENDING && (
          <Text style={styles.statusText}>{t('chat.sendingStatus')}</Text>
        )}
        {isMine && item.status === MESSAGE_STATUS.FAILED && (
          <Text style={styles.statusTextFailed}>{t('chat.failedStatus')}</Text>
        )}
      </TouchableOpacity>
    );
  }, [retrySend, t]);

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={90}
    >
      <FlatList
        ref={listRef}
        data={messages}
        keyExtractor={keyExtractor}
        onContentSizeChange={() => listRef.current?.scrollToEnd()}
        renderItem={renderItem}
      />
      <View style={styles.inputBar}>
        <TextInput
          style={styles.input}
          placeholder={t('chat.inputPlaceholder')}
          value={text}
          onChangeText={setText}
          multiline
        />
        <TouchableOpacity style={styles.sendBtn} onPress={send} disabled={!identity}>
          <Text style={styles.sendText}>▶</Text>
        </TouchableOpacity>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#ECE5DD' },
  bubble: { maxWidth: '75%', padding: 10, borderRadius: 10, marginVertical: 4, marginHorizontal: 10 },
  me: { backgroundColor: '#DCF8C6', alignSelf: 'flex-end' },
  them: { backgroundColor: '#fff', alignSelf: 'flex-start' },
  bubbleText: { fontSize: 15 },
  statusText: { fontSize: 11, color: '#888', marginTop: 2, textAlign: 'right' },
  statusTextFailed: { fontSize: 11, color: '#c0392b', marginTop: 2, textAlign: 'right' },
  systemBubble: { alignSelf: 'center', backgroundColor: '#FFF3CD', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 6, marginVertical: 6, maxWidth: '85%' },
  systemText: { fontSize: 12, color: '#7a5c00', textAlign: 'center' },
  inputBar: { flexDirection: 'row', padding: 8, backgroundColor: '#fff', alignItems: 'center' },
  input: { flex: 1, backgroundColor: '#f0f0f0', borderRadius: 20, paddingHorizontal: 14, paddingVertical: 8, fontSize: 15, maxHeight: 100 },
  sendBtn: { backgroundColor: '#075E54', borderRadius: 25, width: 44, height: 44, justifyContent: 'center', alignItems: 'center', marginLeft: 8 },
  sendText: { color: '#fff', fontSize: 18 },
});