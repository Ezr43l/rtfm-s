export const passwordCharacters = {
  uppercase: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  lowercase: 'abcdefghijklmnopqrstuvwxyz',
  digits: '0123456789',
  symbols: '!@#$%^&*()-_=+[]{};:,.?',
}

export type PasswordGroup = keyof typeof passwordCharacters
export const passwordLength = { min: 4, max: 128, initial: 24 }

export function generatePassword(length: number, groups: ReadonlySet<PasswordGroup>, excludeSimilar: boolean): string {
  if (!Number.isInteger(length) || length < passwordLength.min || length > passwordLength.max) {
    throw new Error(`Elige una longitud entre ${passwordLength.min} y ${passwordLength.max} caracteres.`)
  }
  const pools = Array.from(groups, group => excludeSimilar ? passwordCharacters[group].replace(/[0O1Il]/g, '') : passwordCharacters[group])
  if (!pools.length) throw new Error('Selecciona al menos un tipo de carácter.')
  if (!globalThis.crypto?.getRandomValues) throw new Error('Este navegador no puede generar una contraseña segura.')

  const alphabet = pools.join('')
  const sample = new Uint32Array(1)
  const range = 2 ** 32
  const limit = range - range % alphabet.length

  function drawCharacter() {
    do { globalThis.crypto.getRandomValues(sample) } while (sample[0] >= limit)
    return alphabet[sample[0] % alphabet.length]
  }

  // Sample uniformly from the passwords that contain every selected character group.
  let value: string[]
  do {
    value = Array.from({ length }, drawCharacter)
  } while (!pools.every(pool => value.some(character => pool.includes(character))))
  return value.join('')
}
