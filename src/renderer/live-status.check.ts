/**
 * Type-level checks, enforced by the type check (`just check`); this file is never run or bundled.
 * A live row's status, where it enters the renderer (the snapshot each preload bridge delivers),
 * takes exactly the values of `LiveStatus`, the main process's own names, and nothing else: a
 * status word the main process never publishes, or a plain string, fails to compile.
 */
import type { LiveStatus } from "../app/live-status.mjs";
import type { PanelBridge, PetBridge } from "./bridge";

/** Compiles only when `T` is `true`. */
type Holds<T extends true> = T;

/** `true` when `A` and `B` accept exactly the same values. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

/** The status of a live row in the snapshot a bridge delivers to its page. */
type DeliveredStatus<Bridge extends { onSnapshot: PanelBridge["onSnapshot"] }> =
  Parameters<Parameters<Bridge["onSnapshot"]>[0]>[0]["live"][number]["status"];

type PanelStatus = DeliveredStatus<PanelBridge>;
type PetStatus = DeliveredStatus<PetBridge>;

/** Every value of the main process's `LiveStatus`, read from the frozen object itself. */
type MainProcessStatus = (typeof LiveStatus)[keyof typeof LiveStatus];

export type PanelStatusIsLiveStatus = Holds<Same<PanelStatus, MainProcessStatus>>;
export type PetStatusIsLiveStatus = Holds<Same<PetStatus, MainProcessStatus>>;
export type UnknownStatusRejected = Holds<"sleeping" extends PanelStatus ? false : true>;
export type MisspelledStatusRejected = Holds<"needs_you" extends PanelStatus ? false : true>;
export type PlainStringRejected = Holds<string extends PanelStatus ? false : true>;
