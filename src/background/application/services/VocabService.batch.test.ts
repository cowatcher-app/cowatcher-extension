import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockCallChat = vi.fn();
const mockIsVocabActive = vi.fn();
const mockIsSupervisorActive = vi.fn();
const mockIsTranslatorActive = vi.fn();
const mockGetAdapter = vi.fn();

vi.mock('./LlmService', () => ({
    LlmService: {
        getInstance: () => ({
            init: vi.fn().mockResolvedValue(undefined),
            callChat: mockCallChat,
            isVocabActive: mockIsVocabActive,
            isSupervisorActive: mockIsSupervisorActive,
            isTranslatorActive: mockIsTranslatorActive,
        }),
    },
}));

vi.mock('@shared/infrastructure/storage/BrowserStorageFactory', () => ({
    BrowserStorageFactory: {
        getStorage: () => ({
            get: vi.fn().mockResolvedValue({}),
            set: vi.fn().mockResolvedValue(undefined),
        }),
    },
}));

vi.mock('../../infrastructure/cache/TrackCacheRepositoryFactory', () => ({
    TrackCacheRepositoryFactory: {
        getRepository: () => ({}),
    },
}));

vi.mock('@shared/infrastructure/phonetic/PhoneticAdapterFactory', () => ({
    PhoneticAdapterFactory: {
        getAdapter: (...args: unknown[]) => mockGetAdapter(...args),
    },
}));

import { VocabService } from './VocabService';
import { Language } from '@shared/domain/value-objects/Language';

const JA = Language.resolve('ja');
const EN = Language.resolve('en');
const ZH_CN = Language.resolve('zh-CN');

describe('VocabService.lookupWordDefinitionsBatch', () => {
    let service: VocabService;

    beforeEach(() => {
        vi.clearAllMocks();
        (VocabService as unknown as { instance: VocabService | null }).instance =
            null;
        service = VocabService.getInstance();
        mockIsVocabActive.mockResolvedValue(false);
        mockIsSupervisorActive.mockResolvedValue(false);
        mockIsTranslatorActive.mockResolvedValue(false);
        mockGetAdapter.mockReturnValue(null);
    });

    it('batches multiple words into one LLM JSON request and merges dictMeaning & deterministic reading', async () => {
        mockIsVocabActive.mockResolvedValue(true);
        mockGetAdapter.mockImplementation((lang: string) => {
            if (lang === 'ja') {
                return {
                    getLemma: vi.fn(async (w: string) => w),
                    getWordReading: vi.fn(async (w: string) =>
                        w === '食べる' ? 'たべる' : 'のむ',
                    ),
                    getMeaning: vi.fn(async (w: string) =>
                        w === '食べる' ? 'dict: eat' : 'dict: drink',
                    ),
                };
            }
            return null;
        });

        mockCallChat.mockResolvedValueOnce(
            JSON.stringify({
                results: [
                    {
                        index: 0,
                        word: '食べる',
                        lemma: '食べる',
                        reading: 'たべる',
                        pos: 'verb',
                        meaning: '吃',
                        grammarNotes: '一段动词',
                        exampleSentence: '朝ごはんを食べる。',
                        exampleTranslation: '吃早饭。',
                    },
                    {
                        index: 1,
                        word: '飲む',
                        lemma: '飲む',
                        reading: 'のむ',
                        pos: 'verb',
                        meaning: '喝',
                        grammarNotes: '五段动词',
                        exampleSentence: '水を飲む。',
                        exampleTranslation: '喝水。',
                    },
                ],
            }),
        );

        const res = await service.lookupWordDefinitionsBatch({
            items: [
                {
                    word: '食べる',
                    contextSentence: '',
                    sourceLang: JA,
                    targetLang: ZH_CN,
                    preferredRole: 'vocab',
                },
                {
                    word: '飲む',
                    contextSentence: '',
                    sourceLang: JA,
                    targetLang: ZH_CN,
                    preferredRole: 'vocab',
                },
            ],
        });

        expect(mockCallChat).toHaveBeenCalledTimes(1);
        expect(mockCallChat.mock.calls[0][0]).toBe('vocab');
        expect(res.success).toBe(true);
        expect(res.data).toHaveLength(2);
        expect(res.data?.[0]).toMatchObject({
            word: '食べる',
            reading: 'たべる',
            pos: 'verb',
            dictMeaning: 'dict: eat',
            meaning: '吃',
            exampleSentence: '朝ごはんを食べる。',
        });
        expect(res.data?.[1]).toMatchObject({
            word: '飲む',
            reading: 'のむ',
            dictMeaning: 'dict: drink',
            meaning: '喝',
        });
    });

    it('runs online dictionary lookups with bounded concurrency (<= 4) when no LLM is active', async () => {
        let inFlight = 0;
        let maxInFlight = 0;

        mockGetAdapter.mockImplementation((lang: string) => {
            if (lang === 'en') {
                return {
                    getLemma: vi.fn(async (w: string) => w),
                    getWordReading: vi.fn(async () => ''),
                    getMeaning: vi.fn(async (w: string) => {
                        inFlight++;
                        maxInFlight = Math.max(maxInFlight, inFlight);
                        await new Promise((r) => setTimeout(r, 10));
                        inFlight--;
                        return `meaning(${w})`;
                    }),
                };
            }
            return null;
        });

        const words = Array.from({ length: 10 }, (_, i) => ({
            word: `word${i}`,
            contextSentence: '',
            sourceLang: EN,
            targetLang: ZH_CN,
        }));

        const res = await service.lookupWordDefinitionsBatch({ items: words });

        expect(mockCallChat).not.toHaveBeenCalled();
        expect(maxInFlight).toBeGreaterThan(1);
        expect(maxInFlight).toBeLessThanOrEqual(4);
        expect(res.data?.map((d) => d?.meaning)).toEqual(
            words.map((w) => `meaning(${w.word})`),
        );
    });

    it('falls back per-item when LLM omits an item from batch response', async () => {
        mockIsSupervisorActive.mockResolvedValue(true);

        // First call: batch returns only index 0, omits index 1
        mockCallChat.mockResolvedValueOnce(
            JSON.stringify({
                results: [
                    {
                        index: 0,
                        word: '猫',
                        lemma: '猫',
                        reading: 'ねこ',
                        pos: 'noun',
                        meaning: '猫',
                    },
                ],
            }),
        );
        // Second call: single fallback for omitted index 1
        mockCallChat.mockResolvedValueOnce(
            JSON.stringify({
                word: '犬',
                lemma: '犬',
                reading: 'いぬ',
                pos: 'noun',
                meaning: '狗',
            }),
        );

        const res = await service.lookupWordDefinitionsBatch({
            items: [
                {
                    word: '猫',
                    contextSentence: '',
                    sourceLang: JA,
                    targetLang: ZH_CN,
                },
                {
                    word: '犬',
                    contextSentence: '',
                    sourceLang: JA,
                    targetLang: ZH_CN,
                },
            ],
        });

        expect(mockCallChat).toHaveBeenCalledTimes(2);
        expect(res.data?.[0]?.meaning).toBe('猫');
        expect(res.data?.[1]?.meaning).toBe('狗');
    });
});
