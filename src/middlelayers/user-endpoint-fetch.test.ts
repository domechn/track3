import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { invokeMock, fetchMock } = vi.hoisted(() => ({ invokeMock: vi.fn(), fetchMock: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }))
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: fetchMock }))

import { resetUserEndpointGrantsForTests, userEndpointFetch } from "./user-endpoint-fetch"

beforeEach(() => {
  vi.clearAllMocks()
  resetUserEndpointGrantsForTests()
  invokeMock.mockResolvedValue(null)
  ;(globalThis as { isTauri?: boolean }).isTauri = true
  fetchMock.mockResolvedValue({ ok: true, status: 200 })
})

afterEach(() => {
  delete (globalThis as { isTauri?: boolean }).isTauri
})

describe("userEndpointFetch", () => {
  it("adds the endpoint origin to the HTTP scope before the request", async () => {
    const init = { method: "POST", body: "{}" }
    await userEndpointFetch("https://api.example.com/v1/chat/completions", init)
    expect(invokeMock).toHaveBeenCalledWith("allow_user_http_endpoint", { url: "https://api.example.com" })
    expect(fetchMock).toHaveBeenCalledWith("https://api.example.com/v1/chat/completions", init)
    expect(invokeMock.mock.invocationCallOrder[0]).toBeLessThan(fetchMock.mock.invocationCallOrder[0])
  })

  it("asks once per origin", async () => {
    await userEndpointFetch("https://api.example.com/v1/a")
    await userEndpointFetch("https://api.example.com/v1/b")
    await userEndpointFetch("http://localhost:11434/v1/chat")
    expect(invokeMock.mock.calls).toEqual([
      ["allow_user_http_endpoint", { url: "https://api.example.com" }],
      ["allow_user_http_endpoint", { url: "http://localhost:11434" }],
    ])
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it("still sends the request when the grant is refused, and asks again next time", async () => {
    invokeMock.mockRejectedValueOnce("plain http is only allowed for localhost and 127.0.0.1")
    vi.spyOn(console, "warn").mockImplementation(() => {})
    await userEndpointFetch("http://192.168.1.2:11434/v1")
    await userEndpointFetch("http://192.168.1.2:11434/v1")
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(invokeMock).toHaveBeenCalledTimes(2)
  })

  it("only asks inside the Tauri webview", async () => {
    delete (globalThis as { isTauri?: boolean }).isTauri
    await userEndpointFetch("https://api.example.com/v1")
    expect(invokeMock).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it("does not ask for a URL that cannot be parsed", async () => {
    await userEndpointFetch("not a url")
    expect(invokeMock).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledWith("not a url", undefined)
  })
})
