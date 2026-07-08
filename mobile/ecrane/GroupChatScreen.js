import React, { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import {
  View, Text, FlatList, TextInput,
  TouchableOpacity, StyleSheet, KeyboardAvoidingView, Platform, Alert
} from 'react-native';
import { sendGroupMessage, connectWebSocket, ApiValidationError, ApiRequestError } from '../servicii/api';
import { getIdentity, getGroupMessages, saveGroupMessages, getContacts, getGroups, saveGroups } from '../servicii/stocare';
import { encryptMessage, decryptMessage, DecryptionError } from '../servicii/crypto';
import { useTranslation } from '../i18n';

// ─── Constante de domeniu (aceleași convenții ca ChatScreen.js) ───────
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

let localMessageCounter = 0;
const createLocalMessageId = () => {
  localMessageCounter += 1;
  return `${Date.now()}-${localMessageCounter}`;
};

const createSystemMessage = (text) => ({
  id: createLocalMessageId(),
  text,
  from: 'system',
  status: MESSAGE_STATUS.SENT,
});

/**
 * Hook dedicat conexiunii WebSocket pentru chat de grup (SRP, oglindește
 * useChatConnection din ChatScreen.js). Diferența esențială: un frame
 * primit e relevant DOAR dacă `frame.group_id` se potrivește cu grupul
 * curent — server-ul rutează pe același socket atât mesaje 1-la-1 cât și
 * mesaje de grup (vezi app/services/delivery.py), deci discriminarea
 * trebuie făcută explicit aici, nu presupusă.
 *
 * Decriptarea unui mesaj de grup primit necesită cheia publică a
 * EXPEDITORULUI (senderPublicKey), nu a grupului — grupul nu are cheie
 * proprie (design zero-knowledge: serverul nu deține nicio cheie de
 * criptare). `resolveSenderPublicKey` caută acea cheie printre membrii
 * cunoscuți local ai grupului.
 */
function useGroupChatConnection({ myFullId, myUsername, myPrivateKey, groupId, resolveSenderPublicKey, onMessageReceived, t }) {
  const wsRef = useRef(null);

  useEffect(() => {
    if (!myFullId || !myUsername) return undefined;

    let isActive = true;

    const handleIncomingFrame = async (frame) => {
      if (!isActive) return;
      if (frame.type !== WS_FRAME_TYPE.MESSAGE) return;
      if (frame.group_id !== groupId) return; // nu e pentru acest grup

      const encryptedPayload = frame.payload;
      const senderId = frame.sender_id;
      if (!encryptedPayload || !senderId) return;

      const senderPublicKey = resolveSenderPublicKey(senderId);
      if (!senderPublicKey) {
        // Expeditor necunoscut local (nu-l avem ca membru/contact cu
        // cheie publică) — nu putem decripta, dar semnalăm explicit în
        // loc să ignorăm tăcut mesajul.
        onMessageReceived(createSystemMessage(t('groupChat.decryptionFailedMessage')));
        return;
      }

      try {
        const decrypted = decryptMessage(encryptedPayload, senderPublicKey, myPrivateKey);
        onMessageReceived({
          id: createLocalMessageId(),
          text: decrypted,
          from: 'them',
          senderId,
          status: MESSAGE_STATUS.SENT,
        });
      } catch (e) {
        console.error('Decriptare eșuată pentru mesaj de grup primit:', e);
        onMessageReceived(createSystemMessage(t('groupChat.decryptionFailedMessage')));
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myFullId, myUsername, myPrivateKey, groupId, onMessageReceived, t]);

  return wsRef;
}

export default function GroupChatScreen({ route, navigation }) {
  const { group } = route.params;
  const { t } = useTranslation();
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState('');
  const [identity, setIdentity] = useState(null);
  // Membrii cunoscuți local, cu cheile lor publice — sursa de adevăr
  // pentru fan-out (cine primește mesajul) și pentru decriptare (cu ce
  // cheie decriptez ce am primit). Reconstruit la fiecare montare din
  // group.members salvat + contactele curente, ca un membru adăugat
  // ulterior ca și contact să devină disponibil fără o acțiune separată.
  const [knownMembers, setKnownMembers] = useState(group.members || []);
  const listRef = useRef(null);

  const appendMessage = useCallback((msg) => {
    setMessages((prev) => {
      const updated = [...prev, msg];
      saveGroupMessages(group.groupId, updated).catch((e) =>
        console.error('Nu s-au putut salva mesajele de grup local:', e)
      );
      return updated;
    });
  }, [group.groupId]);

  useEffect(() => {
    navigation.setOptions({ title: group.name });
  }, [navigation, group.name]);

  useEffect(() => {
    let isMounted = true;

    const loadInitialData = async () => {
      try {
        const [ident, saved, contacts] = await Promise.all([
          getIdentity(),
          getGroupMessages(group.groupId),
          getContacts(),
        ]);
        if (!isMounted) return;

        setIdentity(ident);
        setMessages(saved);

        // Completăm knownMembers cu orice contact salvat care nu era deja
        // în lista de membri persistată a grupului (ex: adminul a adăugat
        // ca și contact un membru care s-a alăturat ulterior). Nu
        // eliminăm membri existenți — doar adăugăm ce lipsește.
        const existingIds = new Set((group.members || []).map((m) => m.fullId));
        const extraFromContacts = contacts
          .filter((c) => !existingIds.has(c.fullId))
          .map((c) => ({ fullId: c.fullId, username: c.username, publicKey: c.publicKey, isAdmin: false }));

        if (extraFromContacts.length > 0) {
          const merged = [...(group.members || []), ...extraFromContacts];
          setKnownMembers(merged);

          const allGroups = await getGroups();
          const updatedGroups = allGroups.map((g) =>
            g.groupId === group.groupId ? { ...g, members: merged } : g
          );
          await saveGroups(updatedGroups);
        }
      } catch (e) {
        console.error('Eroare la încărcarea identității/mesajelor de grup:', e);
        if (isMounted) {
          setMessages([createSystemMessage(t('groupChat.loadErrorMessage'))]);
        }
      }
    };

    loadInitialData();
    return () => { isMounted = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [group.groupId]);

  const resolveSenderPublicKey = useCallback((senderId) => {
    const member = knownMembers.find((m) => m.fullId === senderId);
    return member?.publicKey || null;
  }, [knownMembers]);

  useGroupChatConnection({
    myFullId: identity?.fullId,
    myUsername: identity?.username,
    myPrivateKey: identity?.privateKey,
    groupId: group.groupId,
    resolveSenderPublicKey,
    onMessageReceived: appendMessage,
    t,
  });

  const updateMessageStatus = useCallback((localId, status) => {
    setMessages((prev) => {
      const updated = prev.map((m) => (m.id === localId ? { ...m, status } : m));
      saveGroupMessages(group.groupId, updated).catch(() => {});
      return updated;
    });
  }, [group.groupId]);

  /**
   * Membrii către care se trimite efectiv acest mesaj: toți membrii
   * cunoscuți local, cu chei publice, EXCLUZÂNDU-mă pe mine. Design
   * zero-knowledge: serverul nu criptează nimic — clientul criptează
   * separat pentru fiecare destinatar (vezi deliver_group_message din
   * app/services/delivery.py, care doar orchestrează N livrări 1-la-1).
   */
  const recipientMembers = useMemo(() => {
    if (!identity?.fullId) return [];
    return knownMembers.filter((m) => m.fullId !== identity.fullId && m.publicKey);
  }, [knownMembers, identity]);

  const performSend = useCallback(async (plainText, localId) => {
    if (!identity) return;

    if (recipientMembers.length === 0) {
      updateMessageStatus(localId, MESSAGE_STATUS.FAILED);
      Alert.alert(t('groups.noMembersWarningTitle'), t('groups.noMembersWarningBody'));
      return;
    }

    try {
      const deliveries = recipientMembers.map((member) => ({
        recipientId: member.fullId,
        encryptedPayload: encryptMessage(plainText, member.publicKey, identity.privateKey),
      }));

      await sendGroupMessage({
        senderId: identity.fullId,
        senderUsername: identity.username,
        groupId: group.groupId,
        deliveries,
      });
      updateMessageStatus(localId, MESSAGE_STATUS.SENT);
    } catch (e) {
      console.error('Trimitere mesaj de grup eșuată:', e);
      updateMessageStatus(localId, MESSAGE_STATUS.FAILED);

      const reason =
        e instanceof ApiValidationError ? 'date invalide' :
        e instanceof ApiRequestError ? e.message :
        'probleme de conexiune';
      console.warn(`Mesaj grup ${localId} marcat FAILED: ${reason}`);
    }
  }, [identity, recipientMembers, group.groupId, updateMessageStatus, t]);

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
      saveGroupMessages(group.groupId, updated).catch(() => {});
      return updated;
    });
    setText('');
    listRef.current?.scrollToEnd();

    performSend(trimmed, localId);
  }, [text, identity, group.groupId, performSend]);

  const retrySend = useCallback((message) => {
    updateMessageStatus(message.id, MESSAGE_STATUS.SENDING);
    performSend(message.text, message.id);
  }, [performSend, updateMessageStatus]);

  const resolveSenderLabel = useCallback((senderId) => {
    const member = knownMembers.find((m) => m.fullId === senderId);
    return member?.username || t('groupChat.unknownSender');
  }, [knownMembers, t]);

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
        {!isMine && (
          <Text style={styles.senderLabel}>{resolveSenderLabel(item.senderId)}</Text>
        )}
        <Text style={styles.bubbleText}>{item.text}</Text>
        {isMine && item.status === MESSAGE_STATUS.SENDING && (
          <Text style={styles.statusText}>{t('groupChat.sendingStatus')}</Text>
        )}
        {isMine && item.status === MESSAGE_STATUS.FAILED && (
          <Text style={styles.statusTextFailed}>{t('groupChat.failedStatus')}</Text>
        )}
      </TouchableOpacity>
    );
  }, [retrySend, resolveSenderLabel, t]);

  const canSend = useMemo(() => {
    if (!group.onlyAdminCanSend) return true;
    return !!group.isAdmin;
  }, [group.onlyAdminCanSend, group.isAdmin]);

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

      {!canSend && (
        <View style={styles.noticeBar}>
          <Text style={styles.noticeText}>{t('groupChat.onlyAdminCanSendNotice')}</Text>
        </View>
      )}

      <View style={styles.inputBar}>
        <TextInput
          style={styles.input}
          placeholder={t('groupChat.inputPlaceholder')}
          value={text}
          onChangeText={setText}
          multiline
          editable={canSend}
        />
        <TouchableOpacity
          style={styles.sendBtn}
          onPress={send}
          disabled={!identity || !canSend}
        >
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
  senderLabel: { fontSize: 12, fontWeight: 'bold', color: '#128C7E', marginBottom: 2 },
  bubbleText: { fontSize: 15 },
  statusText: { fontSize: 11, color: '#888', marginTop: 2, textAlign: 'right' },
  statusTextFailed: { fontSize: 11, color: '#c0392b', marginTop: 2, textAlign: 'right' },
  systemBubble: { alignSelf: 'center', backgroundColor: '#FFF3CD', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 6, marginVertical: 6, maxWidth: '85%' },
  systemText: { fontSize: 12, color: '#7a5c00', textAlign: 'center' },
  noticeBar: { backgroundColor: '#FFF3CD', paddingVertical: 6, paddingHorizontal: 12 },
  noticeText: { fontSize: 12, color: '#7a5c00', textAlign: 'center' },
  inputBar: { flexDirection: 'row', padding: 8, backgroundColor: '#fff', alignItems: 'center' },
  input: { flex: 1, backgroundColor: '#f0f0f0', borderRadius: 20, paddingHorizontal: 14, paddingVertical: 8, fontSize: 15, maxHeight: 100 },
  sendBtn: { backgroundColor: '#075E54', borderRadius: 25, width: 44, height: 44, justifyContent: 'center', alignItems: 'center', marginLeft: 8 },
  sendText: { color: '#fff', fontSize: 18 },
});