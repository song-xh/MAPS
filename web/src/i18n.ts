import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'

const dictionaries = import.meta.glob<Record<string, string>>('./zh/*.ts', { eager: true, import: 'default' })
const language = localStorage.getItem('maps.language') === 'zh' ? 'zh' : 'en'
i18next.on('languageChanged', (value) => {
  document.documentElement.lang = value === 'zh' ? 'zh-CN' : 'en'
  localStorage.setItem('maps.language', value)
})
void i18next.use(initReactI18next).init({
  resources: {
    en: { translation: {} },
    zh: { translation: Object.assign({}, ...Object.values(dictionaries)) },
  },
  lng: language,
  fallbackLng: 'en',
  keySeparator: false,
  nsSeparator: false,
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
})
export function t(key: string, values?: Record<string, string | number>): string {
  if (!key) return key
  return i18next.t(key, { ...values, defaultValue: key })
}
export function locale() {
  return i18next.language === 'zh' ? 'zh-CN' : 'en-GB'
}

export function messageText(message: string) {
  if (i18next.language !== 'zh') return message
  let m = /^Simulating frame (\d+) \/ (\d+)$/.exec(message)
  if (m) return t('Simulating frame {{a}} / {{b}}', { a: m[1], b: m[2] })
  m = /^Episode (\d+)\/(\d+), batch (\d+)\/(\d+)$/.exec(message)
  if (m) return t('Episode {{a}}/{{b}}, batch {{c}}/{{d}}', { a: m[1], b: m[2], c: m[3], d: m[4] })
  m = /^Completed episode (\d+)\/(\d+)$/.exec(message)
  if (m) return t('Completed episode {{a}}/{{b}}', { a: m[1], b: m[2] })
  m =
    /^(\d+) orders across (\d+) platforms in the suggested hour. Up to (\d+) pickups and (\d+) drop-offs per platform./.exec(
      message,
    )
  if (m)
    return (
      '推荐时段内 ' +
      m[2] +
      ' 个平台共 ' +
      m[1] +
      ' 件订单，每平台最多 ' +
      m[3] +
      ' 件取件和 ' +
      m[4] +
      ' 件送件。'
    )
  return t(message)
}
