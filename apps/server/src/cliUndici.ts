import { loadUndici } from "./outboundHttp.ts";

const undici = loadUndici();

export const { Agent, FormData, getGlobalDispatcher } = undici;
export default undici;
