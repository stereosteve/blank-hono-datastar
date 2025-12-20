import { test, expect } from 'bun:test'
import { sanitizeGcpBucketName } from './sanitizeGcpBucketName'

test('converts to lowercase', () => {
  expect(sanitizeGcpBucketName('HELLO')).toBe('hello')
  expect(sanitizeGcpBucketName('HeLLo WoRLD')).toBe('helloworld')
})

test('removes spaces', () => {
  expect(sanitizeGcpBucketName('hello world')).toBe('helloworld')
  expect(sanitizeGcpBucketName('  hello  world  ')).toBe('helloworld')
})

test('removes special characters', () => {
  expect(sanitizeGcpBucketName('hello!@#$%world')).toBe('helloworld')
  expect(sanitizeGcpBucketName('hello&*()world')).toBe('helloworld')
})

test('keeps allowed characters: lowercase letters, numbers, dashes, underscores', () => {
  expect(sanitizeGcpBucketName('hello-world')).toBe('hello-world')
  expect(sanitizeGcpBucketName('hello_world')).toBe('hello_world')
  expect(sanitizeGcpBucketName('hello.world')).toBe('helloworld')
  expect(sanitizeGcpBucketName('hello123')).toBe('hello123')
  expect(sanitizeGcpBucketName('abc-123_test.xyz')).toBe('abc-123_testxyz')
})

test('handles mixed cases', () => {
  expect(sanitizeGcpBucketName('Hello-World_123.test')).toBe(
    'hello-world_123test'
  )
  expect(sanitizeGcpBucketName('My File Name (1).txt')).toBe('myfilename1txt')
})

test('handles empty string', () => {
  expect(sanitizeGcpBucketName('')).toBe('')
})

test('handles only special characters', () => {
  expect(sanitizeGcpBucketName('!@#$%^&*()')).toBe('')
})

test('removes leading non-alphanumeric characters', () => {
  expect(sanitizeGcpBucketName('-hello')).toBe('hello')
  expect(sanitizeGcpBucketName('_hello')).toBe('hello')
  expect(sanitizeGcpBucketName('---hello')).toBe('hello')
  expect(sanitizeGcpBucketName('-_-hello')).toBe('hello')
})

test('removes trailing non-alphanumeric characters', () => {
  expect(sanitizeGcpBucketName('hello-')).toBe('hello')
  expect(sanitizeGcpBucketName('hello_')).toBe('hello')
  expect(sanitizeGcpBucketName('hello---')).toBe('hello')
  expect(sanitizeGcpBucketName('hello-_-')).toBe('hello')
})

test('removes both leading and trailing non-alphanumeric characters', () => {
  expect(sanitizeGcpBucketName('-hello-')).toBe('hello')
  expect(sanitizeGcpBucketName('_hello_world_')).toBe('hello_world')
  expect(sanitizeGcpBucketName('---testfile---')).toBe('testfile')
  expect(sanitizeGcpBucketName('-_-hello-world-_-')).toBe('hello-world')
})
