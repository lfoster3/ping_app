import Ionicons from '@expo/vector-icons/Ionicons';
import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { Card } from '@/components/Card';
import { Screen, ScreenHeader } from '@/components/Screen';

import { useFamily } from '@/data/FamilyProvider';
import { cloudUnavailableReason } from '@/devices/esp32Cloud';
import { statusLine } from '@/data/format';
import { useMessages } from '@/messaging/MessagesProvider';
import { colors, fonts, space } from '@/theme';

type IconName = keyof typeof Ionicons.glyphMap;

export default function SettingsScreen() {
  const { members, me, setMeId, connectBle, disconnectBle, bleUnsupported, connectEsp32, disconnectEsp32 } = useFamily();
  const messaging = useMessages();
  const pedro = members.find((m) => m.id === 'pedro');
  const nico = members.find((m) => m.id === 'nico');
  const [prefs, setPrefs] = useState({
    heartAlerts: true,
    arrivals: true,
    lowBattery: true,
    shareLocation: true,
    shareHeart: true,
  });
  const toggle = (k: keyof typeof prefs) => (v: boolean) => setPrefs((p) => ({ ...p, [k]: v }));

  return (
    <Screen tabBar={false}>
      <ScreenHeader
        back
        icon={<Ionicons name="settings" size={24} color={colors.primary} />}
        title="Settings"
        subtitle="Family, alerts & privacy"
      />

      <Card style={styles.profile}>
        <Avatar member={me} size={52} showState={false} />
        <View style={{ flex: 1 }}>
          <Text style={styles.profileName}>{me.name}</Text>
          <Text style={styles.profileSub}>
            {me.role === 'parent' ? 'Family admin' : 'Family member'} · Ping band connected
          </Text>
        </View>
        {me.role === 'parent' && (
          <View style={styles.badge}>
            <Text style={styles.badgeText}>Admin</Text>
          </View>
        )}
      </Card>

      <Group title="This phone is">
        <View style={styles.whoRow}>
          {members.map((m) => {
            const selected = m.id === me.id;
            return (
              <Pressable
                key={m.id}
                onPress={() => setMeId(m.id)}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                accessibilityLabel={m.name}
                style={[styles.who, selected && styles.whoSelected]}>
                <Avatar member={m} size={30} showState={false} />
                <Text style={[styles.whoName, selected && { color: colors.primary }]}>{m.name}</Text>
              </Pressable>
            );
          })}
        </View>
        <Text style={styles.whoHint}>
          Until accounts exist, pick who’s using this phone. Set two phones to different people to message between them.
        </Text>
      </Group>

      <Group title="Messaging">
        <Row
          first
          icon={messaging.mode === 'cloud' ? 'cloud-done-outline' : 'phone-portrait-outline'}
          iconColor={messaging.mode === 'cloud' && messaging.status !== 'error' ? colors.green : colors.inkSoft}
          title={messaging.mode === 'cloud' ? 'Synced with Supabase' : 'On this phone only'}
          subtitle={
            messaging.mode === 'local'
              ? 'Add your Supabase keys to .env.local to sync (see README)'
              : messaging.status === 'error'
                ? messaging.error ?? 'Couldn’t connect'
                : messaging.status === 'loading'
                  ? 'Connecting…'
                  : 'Texts, pings and voice notes sync live'
          }
        />
        {messaging.mode === 'cloud' && (
          <Row
            icon="notifications-outline"
            title="Message notifications"
            subtitle={messaging.pushSkipped ?? `This phone gets ${me.name}’s messages`}
          />
        )}
      </Group>

      <Group title="Family circle">
        {members.map((m, i) => (
          <Row
            key={m.id}
            first={i === 0}
            leading={<Avatar member={m} size={32} showState={false} />}
            title={m.name}
            subtitle={`${m.role === 'parent' ? 'Parent' : 'Child'} · ${m.id === 'pedro' ? 'WHOOP' : m.id === 'nico' ? 'ESP32' : `band ${m.battery ?? '--'}%`}`}
            chevron
          />
        ))}
        <Row icon="person-add-outline" iconColor={colors.primary} title="Invite family member" tint={colors.primary} chevron />
      </Group>

      <Group title="Alerts">
        <Row first icon="heart-outline" title="Heart rate outside usual range" subtitle="Based on each person's 30-day baseline">
          <Toggle value={prefs.heartAlerts} onValueChange={toggle('heartAlerts')} />
        </Row>
        <Row icon="location-outline" title="Arrivals & departures" subtitle="Home, School and saved places">
          <Toggle value={prefs.arrivals} onValueChange={toggle('arrivals')} />
        </Row>
        <Row icon="battery-half-outline" title="Low band battery">
          <Toggle value={prefs.lowBattery} onValueChange={toggle('lowBattery')} />
        </Row>
        <Row icon="alert-circle-outline" iconColor={colors.red} title="SOS alerts" subtitle="Always on for everyone in the circle">
          <Text style={styles.always}>Always on</Text>
        </Row>
      </Group>

      <Group title="Privacy">
        <Row first icon="navigate-outline" title="Share my location">
          <Toggle value={prefs.shareLocation} onValueChange={toggle('shareLocation')} />
        </Row>
        <Row icon="pulse-outline" title="Share my heart rate">
          <Toggle value={prefs.shareHeart} onValueChange={toggle('shareHeart')} />
        </Row>
        <Row icon="pause-circle-outline" title="Pause sharing for 1 hour" chevron />
      </Group>

      <Group title="Devices">
        <Row first icon="watch-outline" title={`${me.name}'s Ping band`} subtitle="Firmware 1.2.0 · last sync 4 min ago">
          {me.battery !== null && <Text style={styles.value}>{me.battery}%</Text>}
        </Row>
        {pedro?.live && (
          <Row
            icon="bluetooth"
            iconColor={pedro.live.status === 'connected' ? colors.primary : colors.inkSoft}
            title={`${pedro.name}'s ${pedro.live.source === 'simulated' ? 'simulated signal' : 'WHOOP'}`}
            subtitle={
              pedro.live.status === 'error'
                ? pedro.live.error
                : pedro.live.status === 'idle'
                  ? bleUnsupported ?? 'Broadcast Heart Rate over Bluetooth'
                  : statusLine(pedro)
            }>
            {pedro.live.status === 'idle' || pedro.live.status === 'error' ? (
              <Pill label="Connect" onPress={() => connectBle('ble')} disabled={!!bleUnsupported} />




            ) : (
              <Pill label="Disconnect" onPress={disconnectBle} tone="muted" />
            )}
          </Row>
        )}
        {nico?.live && (
          <Row
            icon="wifi"
            iconColor={nico.live.status === 'connected' ? colors.primary : colors.inkSoft}
            title={`${nico.name}'s ${nico.live.source === 'simulated' ? 'simulated signal' : 'Ping band'}`}
            subtitle={
              nico.live.status === 'error'
                ? nico.live.error
                : nico.live.status === 'idle'
                  ? 'Heart rate + GPS over Wi-Fi'
                  : statusLine(nico)
            }>
            {nico.live.status === 'idle' || nico.live.status === 'error' ? (
              <Pill label="Connect" onPress={connectEsp32} />
            ) : (
              <Pill label="Disconnect" onPress={disconnectEsp32} tone="muted" />
            )}
          </Row>
        )}
        {__DEV__ && nico?.live && !cloudUnavailableReason() && (
          <Row icon="hardware-chip-outline" title="Use Nico's USB bridge" subtitle="Dev only — reads the band over USB via tools/serial-bridge.js">
            <Pill label="Use" onPress={() => connectEsp32('bridge')} tone="muted" />
          </Row>
        )}
        {__DEV__ && pedro?.live && pedro.live.source !== 'simulated' && (
          <Row icon="flask-outline" title="Simulate Pedro's signal" subtitle="Dev only — fake data, labelled as simulated">
            <Pill label="Start" onPress={() => connectBle('simulated')} tone="muted" />
          </Row>
        )}
        {__DEV__ && nico?.live && nico.live.source !== 'simulated' && (
          <Row icon="flask-outline" title="Simulate Nico's sensor" subtitle="Dev only — fake ESP32 data">
            <Pill label="Start" onPress={() => connectEsp32('simulated')} tone="muted" />
          </Row>
        )}
      </Group>

      <Group title="Account">
        <Row first icon="help-circle-outline" title="Help & support" chevron />
        <Row icon="shield-checkmark-outline" title="Privacy policy" chevron />
        <Row icon="log-out-outline" iconColor={colors.red} title="Sign out" tint={colors.red} />
      </Group>
    </Screen>
  );
}

function Pill({ label, onPress, disabled, tone = 'primary' }: { label: string; onPress: () => void; disabled?: boolean; tone?: 'primary' | 'muted' }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      hitSlop={6}
      style={({ pressed }) => [
        styles.pill,
        tone === 'muted' && styles.pillMuted,
        (disabled || pressed) && { opacity: disabled ? 0.4 : 0.7 },
      ]}>
      <Text style={[styles.pillText, tone === 'muted' && { color: colors.inkSoft }]}>{label}</Text>
    </Pressable>
  );
}

function Toggle(props: { value: boolean; onValueChange: (v: boolean) => void }) {
  return (
    <Switch
      {...props}
      trackColor={{ false: '#E5E7EB', true: colors.primary }}
      thumbColor="#fff"
      ios_backgroundColor="#E5E7EB"
    />
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={{ marginTop: space.xl }}>
      <Text style={styles.groupTitle}>{title}</Text>
      <Card style={{ overflow: 'hidden' }}>{children}</Card>
    </View>
  );
}

type RowProps = {
  title: string;
  subtitle?: string;
  icon?: IconName;
  iconColor?: string;
  leading?: ReactNode;
  tint?: string;
  chevron?: boolean;
  first?: boolean;
  children?: ReactNode;
};

function Row({ title, subtitle, icon, iconColor = colors.inkSoft, leading, tint, chevron, first, children }: RowProps) {
  // TODO: wire navigation for chevron rows once those screens exist.
  return (
    <Pressable
      disabled={!chevron && !tint}
      accessibilityRole={chevron || tint ? 'button' : undefined}
      style={({ pressed }) => [styles.row, !first && styles.divider, pressed && { backgroundColor: '#F8F9FC' }]}>
      {leading ??
        (icon && (
          <View style={styles.iconWrap}>
            <Ionicons name={icon} size={17} color={iconColor} />
          </View>
        ))}
      <View style={{ flex: 1 }}>
        <Text style={[styles.rowTitle, tint && { color: tint }]}>{title}</Text>
        {subtitle && <Text style={styles.rowSub}>{subtitle}</Text>}
      </View>
      {children}
      {chevron && <Ionicons name="chevron-forward" size={16} color={colors.faint} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  profile: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg },
  profileName: { fontFamily: fonts.display, fontSize: 18, color: colors.ink },
  profileSub: { fontFamily: fonts.body, fontSize: 12.5, color: colors.muted, marginTop: 2 },
  badge: { backgroundColor: colors.primarySoft, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  badgeText: { fontFamily: fonts.bodySemi, fontSize: 11, color: colors.primary },
  groupTitle: {
    fontFamily: fonts.bodySemi,
    fontSize: 12,
    color: colors.muted,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    marginBottom: space.sm,
    marginLeft: 4,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingVertical: 13 },
  divider: { borderTopWidth: 1, borderTopColor: colors.divider },
  iconWrap: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: '#F1F3F8',
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowTitle: { fontFamily: fonts.bodyMedium, fontSize: 14.5, color: colors.ink },
  rowSub: { fontFamily: fonts.body, fontSize: 12, color: colors.muted, marginTop: 2 },
  always: { fontFamily: fonts.bodyMedium, fontSize: 12, color: colors.muted },
  pill: { backgroundColor: colors.primary, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 7 },
  pillMuted: { backgroundColor: '#F1F3F8' },
  pillText: { fontFamily: fonts.bodySemi, fontSize: 12.5, color: '#fff' },
  value: { fontFamily: fonts.bodySemi, fontSize: 13, color: colors.green },
  whoRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, padding: space.md },
  who: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 5,
    paddingLeft: 5,
    paddingRight: 12,
    borderRadius: 999,
    borderWidth: 1.5,
    borderColor: colors.border,
  },
  whoSelected: { borderColor: colors.primary, backgroundColor: colors.primarySoft },
  whoName: { fontFamily: fonts.bodySemi, fontSize: 13, color: colors.inkSoft },
  whoHint: {
    fontFamily: fonts.body,
    fontSize: 12,
    lineHeight: 17,
    color: colors.muted,
    paddingHorizontal: space.lg,
    paddingBottom: space.md,
  },
});
