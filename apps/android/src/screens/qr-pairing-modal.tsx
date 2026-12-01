import { useEffect, useRef, useState } from 'react'
import { Linking, Modal, Pressable, StyleSheet, Text, View } from 'react-native'
import { CameraView, useCameraPermissions } from 'expo-camera'
import { X } from 'lucide-react-native'
import { strings as zhCN } from '../locales/i18n'
import { parsePairingPayload, type PairingPayload } from '../lib/pairing'
import { useResponsiveLayout } from '../ui/responsive'
import { radius, spacing, type, type ThemeColors } from '../ui/theme'
import { useTheme } from '../ui/theme-context'
import { useThemedStyles } from '../ui/use-themed-styles'

/**
 * Camera scanner for the Host's pairing QR code.
 *
 * The scanned text is untrusted: `parsePairingPayload` rejects anything that is
 * not a well-formed pairing payload, and a rejected scan keeps the camera live
 * so the user can simply try again. A successful scan is latched once, because
 * the barcode callback fires on every frame while the code stays in view.
 */
export function QrPairingModal({ visible, onClose, onScanned }: {
  visible: boolean
  onClose: () => void
  onScanned: (payload: PairingPayload) => void
}) {
  const [permission, requestPermission] = useCameraPermissions()
  const [error, setError] = useState<string | undefined>()
  const handled = useRef(false)
  const { colors } = useTheme()
  const styles = useThemedStyles(createStyles)
  const { sheetMaxHeight } = useResponsiveLayout()

  useEffect(() => {
    if (!visible) {
      handled.current = false
      setError(undefined)
      return
    }
    if (permission !== null && !permission.granted && permission.canAskAgain) void requestPermission()
  }, [visible, permission, requestPermission])

  const handleScan = (data: string): void => {
    if (handled.current) return
    const payload = parsePairingPayload(data)
    if (payload === undefined) {
      // Keep scanning: the code may be cropped or something else entirely.
      setError(zhCN.setup.scanPairingInvalid)
      return
    }
    handled.current = true
    setError(undefined)
    onScanned(payload)
  }

  const denied = permission !== null && !permission.granted

  return (
    <Modal visible={visible} animationType="fade" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={[styles.sheet, { maxHeight: sheetMaxHeight }]}>
          <View style={styles.header}>
            <Text style={styles.title}>{zhCN.setup.scanPairingTitle}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={zhCN.common.close} onPress={onClose} hitSlop={10}>
              <X size={20} color={colors.muted} />
            </Pressable>
          </View>
          <Text style={styles.hint}>{zhCN.setup.scanPairingHint}</Text>

          <View style={styles.viewport}>
            {denied
              ? <View style={styles.permissionBox}>
                  <Text style={styles.permissionText}>{zhCN.setup.scanPairingDenied}</Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => { void Linking.openSettings() }}
                    style={({ pressed }) => [styles.permissionButton, pressed && styles.pressed]}
                  >
                    <Text style={styles.permissionButtonText}>{zhCN.setup.scanPairingGrant}</Text>
                  </Pressable>
                </View>
              : <CameraView
                  style={StyleSheet.absoluteFill}
                  facing="back"
                  barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                  onBarcodeScanned={event => handleScan(event.data)}
                />}
          </View>

          {error !== undefined && (
            <Text style={styles.error} accessibilityRole="alert">{error}</Text>
          )}
        </View>
      </View>
    </Modal>
  )
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    backdrop: {
      flex: 1, backgroundColor: 'rgba(0,0,0,0.7)',
      alignItems: 'center', justifyContent: 'center', padding: spacing.lg,
    },
    sheet: {
      width: '100%', maxWidth: 460, borderRadius: radius.xl, backgroundColor: colors.surface,
      padding: spacing.lg, gap: spacing.sm,
    },
    header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    title: { ...type.title, color: colors.ink },
    hint: { ...type.caption, color: colors.muted, lineHeight: 19 },
    viewport: {
      marginTop: spacing.sm, height: 300, borderRadius: radius.lg, overflow: 'hidden',
      backgroundColor: '#000',
    },
    permissionBox: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md, padding: spacing.lg },
    permissionText: { ...type.caption, color: '#eee', textAlign: 'center', lineHeight: 19 },
    permissionButton: {
      paddingHorizontal: spacing.lg, paddingVertical: spacing.sm,
      borderRadius: radius.md, backgroundColor: colors.primary,
    },
    permissionButtonText: { ...type.caption, color: '#fff', fontWeight: '600' },
    pressed: { opacity: 0.75 },
    error: { ...type.caption, color: colors.danger, marginTop: spacing.xs },
  })
}