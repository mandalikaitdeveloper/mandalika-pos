export const POLICY_HEADER: string
export const CLOUDINARY_HOSTS: string[]
export interface PagesHeadersPlugin {
  name: string
  apply: 'build'
  generateBundle(this: { emitFile(file: { type: 'asset'; fileName: string; source: string }): unknown }): void
}
export function apiOrigin(raw?: string): string
export function backofficePolicy(apiUrl?: string): string
export function backofficeHeaders(apiUrl?: string): string
export function browserPosPolicy(apiUrl?: string): string
export function browserPosHeaders(apiUrl?: string): string
export function pagesHeaders(text: string): PagesHeadersPlugin
export function browserPosPlugins(env: Record<string, string | undefined>): PagesHeadersPlugin[]
