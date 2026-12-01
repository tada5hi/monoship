import {
    describe, 
    expect, 
    it,
} from 'vitest';
import { isError, isObject, parseJsonValues } from '../../src/utils/index.ts';

describe('src/utils', () => {
    describe('isObject', () => {
        it('should return true for plain objects', () => {
            expect(isObject({})).toBe(true);
            expect(isObject({ a: 1 })).toBe(true);
        });

        it('should return false for arrays', () => {
            expect(isObject([])).toBe(false);
        });

        it('should return false for null', () => {
            expect(isObject(null)).toBe(false);
        });

        it('should return false for primitives', () => {
            expect(isObject(42)).toBe(false);
            expect(isObject('string')).toBe(false);
            expect(isObject(undefined)).toBe(false);
            expect(isObject(true)).toBe(false);
        });
    });

    describe('isError', () => {
        it('should return true for Error instances', () => {
            expect(isError(new Error('test'))).toBe(true);
        });

        it('should return true for error-like objects', () => {
            expect(isError({ message: 'something went wrong' })).toBe(true);
        });

        it('should return false for objects without message', () => {
            expect(isError({ code: 'ERR' })).toBe(false);
        });

        it('should return false for objects with non-string message', () => {
            expect(isError({ message: 42 })).toBe(false);
            expect(isError({ message: undefined })).toBe(false);
        });

        it('should return false for non-objects', () => {
            expect(isError(null)).toBe(false);
            expect(isError('error')).toBe(false);
            expect(isError(undefined)).toBe(false);
        });
    });

    describe('parseJsonValues', () => {
        it('should parse a single object', () => {
            expect(parseJsonValues('{"a":1}')).toEqual([{ a: 1 }]);
        });

        it('should split two concatenated pretty objects', () => {
            const text = '{\n  "a": [\n    1\n  ]\n}\n{\n  "error": {\n    "code": "EOTP"\n  }\n}\n';

            expect(parseJsonValues(text)).toEqual([{ a: [1] }, { error: { code: 'EOTP' } }]);
        });

        it('should parse a bare string and an array', () => {
            expect(parseJsonValues('"1.0.0"\n')).toEqual(['1.0.0']);
            expect(parseJsonValues('["1.0.0","1.1.0"]')).toEqual([['1.0.0', '1.1.0']]);
        });

        it('should ignore braces inside strings and handle escaped quotes', () => {
            expect(parseJsonValues('{"a":"}{ \\" ]"}{"b":"x"}')).toEqual([{ a: '}{ " ]' }, { b: 'x' }]);
        });

        it('should return nothing for empty or non-string input', () => {
            expect(parseJsonValues('  ')).toEqual([]);
            expect(parseJsonValues(undefined)).toEqual([]);
        });
    });
});
