import { describe, expect, it } from 'vitest';
import { matchHeaderField, parseVocabCsv } from './csvParser';

describe('csvParser header matching & round-trip', () => {
    it('maps exported CoWatcher CSV headers accurately without confusing Contextual Meaning with Sentence', () => {
        expect(matchHeaderField('Word')).toBe('word');
        expect(matchHeaderField('POS')).toBe('pos');
        expect(matchHeaderField('Phonetic')).toBe('phonetic');
        expect(matchHeaderField('Contextual Meaning')).toBe('meaning');
        expect(matchHeaderField('Original Sentence')).toBe('sentence');
        expect(matchHeaderField('Sentence Translation')).toBe(
            'sentenceTranslation',
        );
        expect(matchHeaderField('Context')).toBe('sentence');
        expect(matchHeaderField('Context Sentence')).toBe('sentence');
    });

    it('re-imports exported CSV preserving meaning and sentence in their proper fields', () => {
        const csv = [
            'Word,POS,Phonetic,Contextual Meaning,Original Sentence,Sentence Translation',
            '"食べる","verb","たべる","吃","朝ごはんを食べる。","吃早饭。"',
        ].join('\n');

        const parsed = parseVocabCsv(csv, {
            sourceLang: 'ja',
            targetLang: 'zh-CN',
        });

        expect(parsed.success).toBe(true);
        expect(parsed.words).toHaveLength(1);
        expect(parsed.words[0]).toMatchObject({
            word: '食べる',
            pos: 'verb',
            phonetic: 'たべる',
            meaning: '吃',
            sentence: '朝ごはんを食べる。',
            sentenceTranslation: '吃早饭。',
        });
    });
});
