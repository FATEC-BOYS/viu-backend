import { describe, it, expect, vi } from 'vitest'
vi.mock('../../src/database/client.js', async () => {
  const { criarPrismaMock } = await import('../helpers/prismaMock.js')
  return { default: criarPrismaMock() }
})
vi.mock('../../src/utils/storage.js', () => ({
  uploadFile: vi.fn().mockResolvedValue(undefined),
  deleteFile: vi.fn().mockResolvedValue(undefined),
  signPath: vi.fn().mockResolvedValue('url'),
}))
import { parseFeedbackIds } from '../../src/controllers/arteVersaoController.js'

/*
 * O campo multipart chega como string JSON. Marcar feedback atendido é
 * opcional: campo torto vira lista vazia, nunca erro de upload.
 */
describe('parseFeedbackIds', () => {
  it('lê a lista JSON de ids', () => {
    expect(parseFeedbackIds('["f1","f2"]')).toEqual(['f1', 'f2'])
  })

  it('JSON inválido vira lista vazia', () => {
    expect(parseFeedbackIds('não é json')).toEqual([])
    expect(parseFeedbackIds('["f1",')).toEqual([])
  })

  it('campo ausente ou vazio vira lista vazia', () => {
    expect(parseFeedbackIds(undefined)).toEqual([])
    expect(parseFeedbackIds(null)).toEqual([])
    expect(parseFeedbackIds('')).toEqual([])
    expect(parseFeedbackIds('  ')).toEqual([])
  })

  it('JSON que não é lista vira lista vazia', () => {
    expect(parseFeedbackIds('"f1"')).toEqual([])
    expect(parseFeedbackIds('{"id":"f1"}')).toEqual([])
    expect(parseFeedbackIds('42')).toEqual([])
  })

  it('descarta item que não é string não-vazia', () => {
    expect(parseFeedbackIds('["f1", 42, null, "", "f2"]')).toEqual(['f1', 'f2'])
  })

  it('aceita lista já parseada', () => {
    expect(parseFeedbackIds(['f1', 'f2'])).toEqual(['f1', 'f2'])
  })
})
