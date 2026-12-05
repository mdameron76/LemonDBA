import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, errorMessage, problemsFromDetail } from "./client";

function respond(status: number, body: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("problemsFromDetail", () => {
  it("reads a plain message", () => {
    expect(problemsFromDetail("a target named 'orders' already exists")).toEqual([
      { field: null, message: "a target named 'orders' already exists" },
    ]);
  });

  it("reads 422 validation errors and ties them to the request field", () => {
    expect(
      problemsFromDetail([
        { loc: ["body", "port"], msg: "Input should be less than or equal to 65535", type: "less_than_equal" },
        { loc: ["body", "secret_ref"], msg: "Value error, secret_ref must match LEMONDBA_SECRET_<NAME>", type: "value_error" },
      ]),
    ).toEqual([
      { field: "port", message: "Input should be less than or equal to 65535" },
      { field: "secret_ref", message: "Value error, secret_ref must match LEMONDBA_SECRET_<NAME>" },
    ]);
  });

  it("reads a policy denial object", () => {
    expect(problemsFromDetail({ code: "rate_limited", reason: "diagnostic rate limit reached" })).toEqual([
      { field: null, message: "diagnostic rate limit reached (rate_limited)" },
    ]);
  });

  it("returns nothing for an absent detail", () => {
    expect(problemsFromDetail(null)).toEqual([]);
    expect(problemsFromDetail(undefined)).toEqual([]);
  });
});

describe("api client", () => {
  it("calls the relative /api/v1 base and returns the parsed body", async () => {
    const fetchMock = vi.fn().mockResolvedValue(respond(200, ["postgresql"]));
    vi.stubGlobal("fetch", fetchMock);

    await expect(api.engines()).resolves.toEqual(["postgresql"]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/v1/engines");
  });

  it("sends JSON bodies and encodes path parameters", async () => {
    const fetchMock = vi.fn().mockResolvedValue(respond(200, {}));
    vi.stubGlobal("fetch", fetchMock);

    await api.runDiagnostic("tgt/1", "get_lock_waits", { parameters: { limit: 5 } });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/v1/targets/tgt%2F1/diagnostics/get_lock_waits");
    expect(init.method).toBe("POST");
    expect(init.body).toBe('{"parameters":{"limit":5}}');
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
  });

  it("surfaces the API's 409 message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        respond(409, { detail: "target has investigations; their history references it and is kept" }),
      ),
    );
    const error = await api.deleteTarget("tgt_1").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(409);
    expect(errorMessage(error)).toBe("target has investigations; their history references it and is kept");
  });

  it("exposes 422 field messages for inline display", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        respond(422, { detail: [{ loc: ["body", "host"], msg: "String should match pattern", type: "string_pattern_mismatch" }] }),
      ),
    );
    const error = (await api
      .createTarget({ name: "a", engine: "postgresql", host: "bad host", port: 5432, database: "d", username: "u", secret_ref: "LEMONDBA_SECRET_A" })
      .catch((e: unknown) => e)) as ApiError;
    expect(error.fieldMessage("host")).toBe("String should match pattern");
    expect(error.fieldMessage("port")).toBeUndefined();
    expect(error.generalMessages(["host"])).toEqual([]);
  });

  it("handles 204 No Content", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    await expect(api.deleteTarget("tgt_1")).resolves.toBeUndefined();
  });

  it("reports an unreachable API in plain words", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    const error = (await api.overview().catch((e: unknown) => e)) as ApiError;
    expect(error.status).toBe(0);
    expect(error.message).toMatch(/could not be reached/);
  });
});
