import type { ReactElement, ReactNode } from "react";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ signIn: vi.fn() }));

vi.mock("@/auth", () => ({ signIn: mocks.signIn }));

import SignInPage from "@/app/(public)/sign-in/page";

describe("organizer sign-in page", () => {
  it("uses a fixed dashboard destination for Google sign-in", async () => {
    vi.stubGlobal("React", React);
    const page = (await SignInPage()) as ReactElement<{ children: ReactNode[] }>;
    const form = page.props.children[2] as ReactElement<{
      action: () => Promise<void>;
    }>;

    await form.props.action();

    expect(mocks.signIn).toHaveBeenCalledOnce();
    expect(mocks.signIn).toHaveBeenCalledWith("google", { redirectTo: "/dashboard" });
    vi.unstubAllGlobals();
  });
});
