import { describe, expect, it } from "vitest";
import { newConnectorToken, sameHex, sha256Hex, tokenObjectId } from "../src/token.ts";

const idHex = "ab".repeat(32);

describe("token", () => {
  it("makes a token whose prefix is the object id", async () => {
    const { token, hash } = await newConnectorToken(idHex);
    expect(tokenObjectId(token)).toBe(idHex);
    expect(token.split(".")[1]).toHaveLength(43);
    expect(hash).toBe(await sha256Hex(token));
    expect((await newConnectorToken(idHex)).token).not.toBe(token);
  });

  it("refuses malformed tokens", () => {
    const secret = "A".repeat(43);
    expect(tokenObjectId("abc.def")).toBeNull();
    expect(tokenObjectId(`${"AB".repeat(32)}.${secret}`)).toBeNull();
    expect(tokenObjectId(`${idHex}${secret}`)).toBeNull();
    expect(tokenObjectId(`${idHex}.${secret}A`)).toBeNull();
    expect(tokenObjectId(`${idHex}.${secret}`)).toBe(idHex);
  });

  it("compares hex strings", () => {
    expect(sameHex("abcd", "abcd")).toBe(true);
    expect(sameHex("abcd", "abce")).toBe(false);
    expect(sameHex("abcd", "abc")).toBe(false);
  });
});
