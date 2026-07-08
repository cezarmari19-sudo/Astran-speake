import React, { useEffect, useState, useCallback, useMemo } from 'react';
import {
  View, Text, FlatList, TouchableOpacity,
  StyleSheet, TextInput, Alert, Switch
} from 'react-native';
import { createGroup, joinGroup, ApiValidationError, ApiRequestError } from '../servicii/api';
import { getGroups, saveGroups, getIdentity } from '../servicii/stocare';
import { useTranslation } from '../i18n';

const GROUP_DISPLAY_ID_LENGTH = 7;
const GROUP_NAME_MIN_LENGTH = 3;
const GROUP_NAME_MAX_LENGTH = 100;

const TAB = Object.freeze({
  CREATE: 'create',
  JOIN: 'join',
});

/**
 * Formular de creare grup. Stare locală izolată de lista de grupuri din
 * părinte (SRP), la fel ca AddContactForm din ChatsScreen.js.
 */
function CreateGroupForm({ onCreateGroup, t }) {
  const [nameInput, setNameInput] = useState('');
  const [onlyAdminCanSend, setOnlyAdminCanSend] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = useCallback(async () => {
    if (submitting) return;

    const trimmed = nameInput.trim();
    if (trimmed.length < GROUP_NAME_MIN_LENGTH || trimmed.length > GROUP_NAME_MAX_LENGTH) {
      Alert.alert(t('groups.invalidDataTitle'), t('groups.invalidNameLength'));
      return;
    }

    setSubmitting(true);
    try {
      await onCreateGroup(trimmed, onlyAdminCanSend);
      setNameInput('');
      setOnlyAdminCanSend(false);
    } finally {
      setSubmitting(false);
    }
  }, [nameInput, onlyAdminCanSend, submitting, onCreateGroup, t]);

  return (
    <View style={styles.formCard}>
      <TextInput
        style={styles.input}
        placeholder={t('groups.namePlaceholder')}
        value={nameInput}
        onChangeText={setNameInput}
        maxLength={GROUP_NAME_MAX_LENGTH}
        editable={!submitting}
      />
      <View style={styles.switchRow}>
        <Text style={styles.switchLabel}>{t('groups.onlyAdminCanSendLabel')}</Text>
        <Switch value={onlyAdminCanSend} onValueChange={setOnlyAdminCanSend} disabled={submitting} />
      </View>
      <TouchableOpacity
        style={[styles.primaryBtn, submitting && styles.btnDisabled]}
        onPress={handleSubmit}
        disabled={submitting}
      >
        <Text style={styles.primaryBtnText}>{t('groups.createButton')}</Text>
      </TouchableOpacity>
    </View>
  );
}

/**
 * Formular de alăturare la un grup existent. Cere display_id (7 caractere)
 * ȘI numele exact — aceeași protecție anti-enumerare ca la contacte
 * individuale (vezi comentariile din app/api/groups.py).
 */
function JoinGroupForm({ onJoinGroup, t }) {
  const [idInput, setIdInput] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = useCallback(async () => {
    if (submitting) return;

    if (idInput.length !== GROUP_DISPLAY_ID_LENGTH) {
      Alert.alert(t('groups.invalidDataTitle'), t('groups.invalidJoinIdLength', { length: GROUP_DISPLAY_ID_LENGTH }));
      return;
    }
    const trimmedName = nameInput.trim();
    if (trimmedName.length < GROUP_NAME_MIN_LENGTH) {
      Alert.alert(t('groups.invalidDataTitle'), t('groups.invalidNameLength'));
      return;
    }

    setSubmitting(true);
    try {
      await onJoinGroup(idInput, trimmedName);
      setIdInput('');
      setNameInput('');
    } finally {
      setSubmitting(false);
    }
  }, [idInput, nameInput, submitting, onJoinGroup, t]);

  return (
    <View style={styles.formCard}>
      <TextInput
        style={styles.input}
        placeholder={t('groups.joinIdPlaceholder', { length: GROUP_DISPLAY_ID_LENGTH })}
        value={idInput}
        onChangeText={setIdInput}
        maxLength={GROUP_DISPLAY_ID_LENGTH}
        autoCapitalize="none"
        editable={!submitting}
      />
      <TextInput
        style={styles.input}
        placeholder={t('groups.joinNamePlaceholder')}
        value={nameInput}
        onChangeText={setNameInput}
        maxLength={GROUP_NAME_MAX_LENGTH}
        editable={!submitting}
      />
      <TouchableOpacity
        style={[styles.primaryBtn, submitting && styles.btnDisabled]}
        onPress={handleSubmit}
        disabled={submitting}
      >
        <Text style={styles.primaryBtnText}>{t('groups.joinButton')}</Text>
      </TouchableOpacity>
    </View>
  );
}

export default function GroupsScreen({ navigation }) {
  const { t } = useTranslation();
  const [groups, setGroups] = useState([]);
  const [identity, setIdentity] = useState(null);
  const [activeTab, setActiveTab] = useState(TAB.CREATE);

  useEffect(() => {
    let isMounted = true;

    const loadData = async () => {
      try {
        const [ident, savedGroups] = await Promise.all([getIdentity(), getGroups()]);
        if (!isMounted) return;
        setIdentity(ident);
        setGroups(savedGroups);
      } catch (e) {
        if (isMounted) {
          Alert.alert(t('groups.errorTitle'), t('groups.loadErrorBody'));
        }
      }
    };

    loadData();
    return () => { isMounted = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    navigation.setOptions({ title: t('groups.title') });
  }, [navigation, t]);

  /**
   * Construiește lista de membri stocați local pentru un grup nou-creat
   * sau la care tocmai ne-am alăturat. Doar admin-ul/eu suntem cunoscuți
   * cu certitudine în acel moment — restul membrilor (dacă există deja
   * alții pe server) nu au chei publice cunoscute local decât dacă sunt
   * deja contacte salvate. Fan-out-ul de mesaje (GroupChatScreen) va
   * cripta doar pentru membrii ale căror chei publice le avem local.
   */
  const buildInitialMembers = useCallback((adminFullId, adminUsername, adminPublicKey) => {
    if (!adminFullId) return [];
    return [{
      fullId: adminFullId,
      username: adminUsername,
      publicKey: adminPublicKey,
      isAdmin: true,
    }];
  }, []);

  const handleCreateGroup = useCallback(async (name, onlyAdminCanSend) => {
    if (!identity?.fullId || !identity?.username) return;

    try {
      const result = await createGroup({
        adminId: identity.fullId,
        adminUsername: identity.username,
        name,
        onlyAdminCanSend,
      });

      const newGroup = {
        groupId: result.group_id,
        displayId: result.display_id,
        name: result.name,
        onlyAdminCanSend,
        isAdmin: true,
        members: buildInitialMembers(identity.fullId, identity.username, identity.publicKey),
      };

      const updated = [...groups, newGroup];
      await saveGroups(updated);
      setGroups(updated);

      Alert.alert(
        t('groups.createdTitle'),
        t('groups.createdBody', { name: newGroup.name, id: newGroup.displayId })
      );
    } catch (e) {
      if (e instanceof ApiValidationError) {
        Alert.alert(t('groups.invalidDataTitle'), e.message);
      } else {
        Alert.alert(t('groups.errorTitle'), e.message || t('groups.connectionErrorBody'));
      }
    }
  }, [identity, groups, buildInitialMembers, t]);

  const handleJoinGroup = useCallback(async (groupDisplayId, groupName) => {
    if (!identity?.fullId || !identity?.username) return;

    const alreadyKnown = groups.some(
      (g) => g.displayId === groupDisplayId && g.name === groupName
    );
    if (alreadyKnown) {
      Alert.alert(t('groups.alreadyMemberTitle'), t('groups.alreadyMemberBody'));
      return;
    }

    try {
      const result = await joinGroup({
        userId: identity.fullId,
        userUsername: identity.username,
        groupDisplayId,
        groupName,
      });

      const newGroup = {
        groupId: result.group_id,
        displayId: groupDisplayId,
        name: result.group_name,
        onlyAdminCanSend: false,
        isAdmin: false,
        // La alăturare nu cunoaștem local ceilalți membri (server-ul nu
        // expune lista — zero-knowledge) — doar pe mine. Membrii reali vor
        // deveni cunoscuți pe măsură ce sunt adăugați ca și contacte,
        // fiindcă fan-out-ul de mesaje se bazează pe cheile publice ale
        // contactelor salvate local (vezi GroupChatScreen).
        members: buildInitialMembers(identity.fullId, identity.username, identity.publicKey),
      };

      const updated = [...groups, newGroup];
      await saveGroups(updated);
      setGroups(updated);

      Alert.alert(t('groups.joinedTitle'), t('groups.joinedBody', { name: newGroup.name }));
      setActiveTab(TAB.CREATE);
    } catch (e) {
      if (e instanceof ApiValidationError) {
        Alert.alert(t('groups.invalidDataTitle'), e.message);
      } else if (e instanceof ApiRequestError && e.status === 404) {
        Alert.alert(t('groups.notFoundTitle'), t('groups.notFoundBody'));
      } else if (e instanceof ApiRequestError && e.status === 409) {
        Alert.alert(t('groups.alreadyMemberTitle'), t('groups.alreadyMemberBody'));
      } else {
        Alert.alert(t('groups.errorTitle'), e.message || t('groups.connectionErrorBody'));
      }
    }
  }, [identity, groups, buildInitialMembers, t]);

  const keyExtractor = useCallback((item) => item.groupId, []);

  const renderGroup = useCallback(({ item }) => (
    <TouchableOpacity
      style={styles.groupItem}
      onPress={() => navigation.navigate('GroupChat', { group: item })}
    >
      <View style={styles.avatar}>
        <Text style={styles.avatarText}>{item.name[0].toUpperCase()}</Text>
      </View>
      <View style={styles.groupInfo}>
        <Text style={styles.groupName}>{item.name}</Text>
        <Text style={styles.groupMeta}>
          {t('groups.membersCount', { count: item.members?.length || 1 })}
          {item.isAdmin ? ' · Admin' : ''}
        </Text>
      </View>
    </TouchableOpacity>
  ), [navigation, t]);

  const listEmptyComponent = useMemo(() => (
    <Text style={styles.empty}>{t('groups.emptyList')}</Text>
  ), [t]);

  return (
    <View style={styles.container}>
      <View style={styles.tabBar}>
        <TouchableOpacity
          style={[styles.tabBtn, activeTab === TAB.CREATE && styles.tabBtnActive]}
          onPress={() => setActiveTab(TAB.CREATE)}
        >
          <Text style={[styles.tabBtnText, activeTab === TAB.CREATE && styles.tabBtnTextActive]}>
            {t('groups.createTab')}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.tabBtn, activeTab === TAB.JOIN && styles.tabBtnActive]}
          onPress={() => setActiveTab(TAB.JOIN)}
        >
          <Text style={[styles.tabBtnText, activeTab === TAB.JOIN && styles.tabBtnTextActive]}>
            {t('groups.joinTab')}
          </Text>
        </TouchableOpacity>
      </View>

      {activeTab === TAB.CREATE ? (
        <CreateGroupForm onCreateGroup={handleCreateGroup} t={t} />
      ) : (
        <JoinGroupForm onJoinGroup={handleJoinGroup} t={t} />
      )}

      <FlatList
        data={groups}
        keyExtractor={keyExtractor}
        renderItem={renderGroup}
        ListEmptyComponent={listEmptyComponent}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff' },
  tabBar: { flexDirection: 'row', backgroundColor: '#075E54' },
  tabBtn: { flex: 1, paddingVertical: 12, alignItems: 'center', borderBottomWidth: 3, borderBottomColor: 'transparent' },
  tabBtnActive: { borderBottomColor: '#fff' },
  tabBtnText: { color: '#B2DFDB', fontSize: 14, fontWeight: '600' },
  tabBtnTextActive: { color: '#fff' },
  formCard: { padding: 14, borderBottomWidth: 1, borderColor: '#eee', gap: 10 },
  input: { borderWidth: 1, borderColor: '#ddd', borderRadius: 10, paddingHorizontal: 14, height: 44 },
  switchRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  switchLabel: { fontSize: 14, color: '#333', flex: 1, marginRight: 8 },
  primaryBtn: { backgroundColor: '#075E54', borderRadius: 10, height: 44, justifyContent: 'center', alignItems: 'center' },
  btnDisabled: { opacity: 0.5 },
  primaryBtnText: { color: '#fff', fontSize: 15, fontWeight: 'bold' },
  groupItem: { flexDirection: 'row', alignItems: 'center', padding: 16, borderBottomWidth: 1, borderColor: '#f0f0f0' },
  avatar: { width: 48, height: 48, borderRadius: 24, backgroundColor: '#128C7E', justifyContent: 'center', alignItems: 'center', marginRight: 14 },
  avatarText: { color: '#fff', fontSize: 20, fontWeight: 'bold' },
  groupInfo: { flex: 1 },
  groupName: { fontSize: 16, fontWeight: '500' },
  groupMeta: { fontSize: 12, color: '#999', marginTop: 2 },
  empty: { textAlign: 'center', marginTop: 40, color: '#999', fontSize: 15 },
});