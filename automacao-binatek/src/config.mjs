import { loadEnvFile } from 'node:process'
import { fileURLToPath } from 'node:url'
import { isAbsolute } from 'node:path'
import { isIP } from 'node:net'
import { normalizeSignature, validEmail } from './contact-data.mjs'

const envFile = fileURLToPath(new URL('../.env', import.meta.url))
const campaignPattern = /^[a-z0-9][a-z0-9-]{0,63}$/

export function parseBannerUrl(value) {
  if (!value?.trim()) return undefined
  let url
  try {
    url = new URL(value.trim())
  } catch {
    // Report the configuration key without printing a potentially sensitive URL.
  }
  if (url?.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      !url.hostname.includes('.') || isIP(url.hostname) || /\.(localhost|local|internal)$/i.test(url.hostname) ||
      !/\.(png|jpe?g)$/i.test(url.pathname)) {
    throw new Error('BINATEK_BANNER_URL deve apontar para um PNG ou JPEG público via HTTPS, sem credenciais, consulta ou fragmento.')
  }
  return url
}

export function readConfig(env) {
  const mode = env.BINATEK_MODE?.trim() ?? 'test'
  if (!['test', 'campaign'].includes(mode)) throw new Error('BINATEK_MODE deve ser test ou campaign.')
  const campaignId = env.BINATEK_CAMPAIGN_ID?.trim() || (mode === 'test' ? 'binatek-teste' : '')
  if (!campaignPattern.test(campaignId)) {
    throw new Error('Defina BINATEK_CAMPAIGN_ID com até 64 letras minúsculas, números ou hífens, começando com letra ou número.')
  }
  if (mode === 'campaign' && campaignId === 'binatek-teste') {
    throw new Error('Configure um BINATEK_CAMPAIGN_ID próprio para a campanha real.')
  }
  const preferred = env.OUTLOOK_PREFERRED_ACCOUNT?.trim().toLowerCase() ?? ''
  if (preferred && !validEmail(preferred)) throw new Error('OUTLOOK_PREFERRED_ACCOUNT deve ser um endereço de e-mail válido.')
  const fallback = env.OUTLOOK_FALLBACK_TO_DEFAULT?.trim().toLowerCase() ?? 'true'
  if (!['true', 'false'].includes(fallback)) throw new Error('OUTLOOK_FALLBACK_TO_DEFAULT deve ser true ou false.')
  const rawPort = env.BINATEK_PORT?.trim() ?? '3030'
  if (!/^\d{1,5}$/.test(rawPort) || Number(rawPort) > 65535) throw new Error('BINATEK_PORT deve conter uma porta de 0 a 65535.')
  const dataDir = env.BINATEK_DATA_DIR?.trim()
  if (dataDir && !isAbsolute(dataDir)) throw new Error('BINATEK_DATA_DIR deve ser um caminho absoluto.')
  const bannerUrl = parseBannerUrl(env.BINATEK_BANNER_URL)?.href
  const signature = normalizeSignature(env.BINATEK_SIGNATURE)
  return { mode, campaignId, preferred, fallback: fallback === 'true', port: Number(rawPort), dataDir, bannerUrl, signature }
}

export function loadConfig() {
  try {
    loadEnvFile(envFile)
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('Não foi possível carregar o .env da aplicação. Verifique o arquivo e suas permissões.')
  }
  return readConfig(process.env)
}
