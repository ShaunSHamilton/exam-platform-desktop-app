import "./guard";
import { serve } from "./model";

export type FrameWindow = Window & { connect?: (port: MessagePort) => void };

(window as FrameWindow).connect = (port) => serve(port, document.createElement("canvas"));
