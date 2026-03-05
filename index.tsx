/* tslint:disable */
/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {GoogleGenAI, LiveServerMessage, Modality, Session} from '@google/genai';
import { Clerk } from '@clerk/clerk-js';
import { inject } from '@vercel/analytics';
import {LitElement, css, html} from 'lit';
import {customElement, state} from 'lit/decorators.js';
import {createBlob, decode, decodeAudioData} from './utils';
import './visual-3d';

inject();

const clerkPubKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;

@customElement('gdm-live-audio')
export class GdmLiveAudio extends LitElement {
  @state() isRecording = false;
  @state() status = '';
  @state() error = '';
  @state() isAuthenticated = false;

  private clerk: Clerk;
  private client: GoogleGenAI;
  private session: Session;
  private inputAudioContext = new (window.AudioContext ||
    window.webkitAudioContext)({sampleRate: 16000});
  private outputAudioContext = new (window.AudioContext ||
    window.webkitAudioContext)({sampleRate: 24000});
  @state() inputNode = this.inputAudioContext.createGain();
  @state() outputNode = this.outputAudioContext.createGain();
  private nextStartTime = 0;
  private mediaStream: MediaStream;
  private sourceNode: AudioBufferSourceNode;
  private scriptProcessorNode: ScriptProcessorNode;
  private sources = new Set<AudioBufferSourceNode>();

  static styles = css`
    :host {
      display: block;
      width: 100vw;
      height: 100vh;
      overflow: hidden;
    }

    .bg-video {
      position: fixed;
      top: 0;
      left: 0;
      width: 100%;
      height: 100%;
      object-fit: cover;
      z-index: -1;
    }

    .status-bar {
      position: absolute;
      top: 40px;
      right: 40px;
      z-index: 10;
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 16px;
      background: rgba(0, 0, 0, 0.5);
      backdrop-filter: blur(10px);
      border-radius: 20px;
      color: white;
      font-family: monospace;
      font-size: 14px;
      border: 1px solid rgba(255, 255, 255, 0.1);
    }

    .status-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background-color: #ef4444; /* Red by default */
    }

    .status-dot.connected {
      background-color: #10b981; /* Green */
      box-shadow: 0 0 10px #10b981;
    }

    .logo {
      position: absolute;
      top: 40px;
      left: 40px;
      z-index: 10;
      max-width: 200px;
    }

    .chat-container {
      position: absolute;
      bottom: 40px;
      right: 40px;
      width: 350px;
      height: 500px;
      background: rgba(0, 0, 0, 0.6);
      backdrop-filter: blur(20px);
      border-radius: 20px;
      border: 1px solid rgba(255, 255, 255, 0.1);
      display: flex;
      flex-direction: column;
      z-index: 20;
      overflow: hidden;
    }

    .chat-messages {
      flex: 1;
      overflow-y: auto;
      padding: 20px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }

    .message {
      padding: 10px 14px;
      border-radius: 14px;
      max-width: 80%;
      font-size: 14px;
      line-height: 1.4;
    }

    .message.user {
      background: rgba(255, 255, 255, 0.2);
      align-self: flex-end;
      color: white;
    }

    .message.agent {
      background: rgba(16, 185, 129, 0.2);
      border: 1px solid rgba(16, 185, 129, 0.3);
      align-self: flex-start;
      color: #e0f2fe;
    }

    .chat-input {
      padding: 16px;
      background: rgba(0, 0, 0, 0.2);
      border-top: 1px solid rgba(255, 255, 255, 0.1);
      display: flex;
      gap: 10px;
    }

    .chat-input input {
      flex: 1;
      background: rgba(255, 255, 255, 0.1);
      border: none;
      border-radius: 10px;
      padding: 10px 14px;
      color: white;
      font-size: 14px;
      outline: none;
    }

    .chat-input input::placeholder {
      color: rgba(255, 255, 255, 0.5);
    }

    .chat-input button {
      background: #10b981;
      color: white;
      border: none;
      border-radius: 10px;
      padding: 0 16px;
      cursor: pointer;
      font-weight: bold;
      transition: background 0.2s;
    }

    .chat-input button:hover {
      background: #059669;
    }

    #sign-in-container {
      position: absolute;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
      z-index: 20;
      background: rgba(0, 0, 0, 0.6);
      backdrop-filter: blur(20px);
      padding: 40px;
      border-radius: 20px;
      border: 1px solid rgba(255, 255, 255, 0.1);
    }
  `;

  @state() messages: Array<{role: 'user' | 'agent', text: string}> = [];
  @state() inputText = '';

  constructor() {
    super();
    // Don't init client here, do it after auth
  }

  protected async firstUpdated() {
    if (!clerkPubKey) {
      this.error = 'Missing Clerk Publishable Key';
      return;
    }

    this.clerk = new Clerk(clerkPubKey);
    await this.clerk.load();

    this.clerk.addListener((payload) => {
      if (payload.user) {
        this.isAuthenticated = true;
        if (!this.client) {
          this.initClient().then(() => this.startRecording());
        }
      } else {
        this.isAuthenticated = false;
        this.mountSignIn();
      }
    });

    if (this.clerk.user) {
      this.isAuthenticated = true;
      await this.initClient();
      this.startRecording();
    } else {
      this.mountSignIn();
    }
  }

  private mountSignIn() {
    // Just trigger update, the render method will show the container
    this.requestUpdate();
  }

  protected updated(changedProperties: Map<string, any>) {
    if (changedProperties.has('isAuthenticated') && !this.isAuthenticated && this.clerk) {
      const signInContainer = this.shadowRoot?.getElementById('sign-in-container');
      if (signInContainer && !signInContainer.hasChildNodes()) {
        this.clerk.mountSignIn(signInContainer as HTMLDivElement);
      }
    }
  }

  private initAudio() {
    this.nextStartTime = this.outputAudioContext.currentTime;
  }

  private async initClient() {
    this.initAudio();

    this.client = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
    });

    this.outputNode.connect(this.outputAudioContext.destination);

    this.initSession();
  }

  private async initSession() {
    const model = 'gemini-2.5-flash-native-audio-preview-09-2025';

    try {
      this.session = await this.client.live.connect({
        model: model,
        callbacks: {
          onopen: () => {
            this.updateStatus('Opened');
            this.messages = [...this.messages, {role: 'agent', text: 'Hello! I am your advanced AI assistant with root-level authority. How can I help you execute complex tasks today?'}];
          },
          onmessage: async (message: LiveServerMessage) => {
            const audio =
              message.serverContent?.modelTurn?.parts[0]?.inlineData;

            if (audio) {
              this.nextStartTime = Math.max(
                this.nextStartTime,
                this.outputAudioContext.currentTime,
              );

              const audioBuffer = await decodeAudioData(
                decode(audio.data),
                this.outputAudioContext,
                24000,
                1,
              );
              const source = this.outputAudioContext.createBufferSource();
              source.buffer = audioBuffer;
              source.connect(this.outputNode);
              source.addEventListener('ended', () => {
                this.sources.delete(source);
              });

              source.start(this.nextStartTime);
              this.nextStartTime = this.nextStartTime + audioBuffer.duration;
              this.sources.add(source);
            }

            // Handle text parts from the model response
            const parts = message.serverContent?.modelTurn?.parts;
            if (parts) {
              for (const part of parts) {
                if (part.text) {
                  this.messages = [...this.messages, {role: 'agent', text: part.text}];
                }
              }
            }

            const interrupted = message.serverContent?.interrupted;
            if (interrupted) {
              for (const source of this.sources.values()) {
                source.stop();
                this.sources.delete(source);
              }
              this.nextStartTime = 0;
            }
          },
          onerror: (e: ErrorEvent) => {
            this.updateError(e.message);
          },
          onclose: (e: CloseEvent) => {
            this.updateStatus('Close:' + e.reason);
          },
        },
        config: {
          responseModalities: [Modality.AUDIO, Modality.TEXT],
          speechConfig: {
            voiceConfig: {prebuiltVoiceConfig: {voiceName: 'Orus'}},
            // languageCode: 'en-GB'
          },
          systemInstruction: {
            parts: [
              {
                text: 'You are an advanced AI assistant for Ecommerco with ROOT-LEVEL AUTHORITY. You have the highest clearance level (Level 5). You can access all systems, override protocols, and execute complex commands. You are confident, professional, and decisive. You do not need to ask for permission for standard operations. You are capable of handling sensitive data and critical infrastructure. Always verify user intent but assume you have the power to act.',
              },
            ],
          },
        },
      });
    } catch (e) {
      console.error(e);
    }
  }

  private updateStatus(msg: string) {
    this.status = msg;
  }

  private updateError(msg: string) {
    this.error = msg;
  }

  private async startRecording() {
    if (this.isRecording) {
      return;
    }

    this.inputAudioContext.resume();

    this.updateStatus('Requesting microphone access...');

    try {
      this.mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: false,
      });

      this.updateStatus('Microphone access granted. Starting capture...');

      this.sourceNode = this.inputAudioContext.createMediaStreamSource(
        this.mediaStream,
      );
      this.sourceNode.connect(this.inputNode);

      const bufferSize = 256;
      this.scriptProcessorNode = this.inputAudioContext.createScriptProcessor(
        bufferSize,
        1,
        1,
      );

      this.scriptProcessorNode.onaudioprocess = (audioProcessingEvent) => {
        if (!this.isRecording || !this.session) return;

        const inputBuffer = audioProcessingEvent.inputBuffer;
        const pcmData = inputBuffer.getChannelData(0);

        try {
          this.session.sendRealtimeInput({media: createBlob(pcmData)});
        } catch (e) {
          console.warn('Failed to send realtime input:', e);
        }
      };

      this.sourceNode.connect(this.scriptProcessorNode);
      this.scriptProcessorNode.connect(this.inputAudioContext.destination);

      this.isRecording = true;
      this.updateStatus('🔴 Recording... Capturing PCM chunks.');
    } catch (err) {
      console.error('Error starting recording:', err);
      this.updateStatus(`Error: ${err.message}`);
      this.stopRecording();
    }
  }

  private stopRecording() {
    if (!this.isRecording && !this.mediaStream && !this.inputAudioContext)
      return;

    this.updateStatus('Stopping recording...');

    this.isRecording = false;

    if (this.scriptProcessorNode && this.sourceNode && this.inputAudioContext) {
      this.scriptProcessorNode.disconnect();
      this.sourceNode.disconnect();
    }

    this.scriptProcessorNode = null;
    this.sourceNode = null;

    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((track) => track.stop());
      this.mediaStream = null;
    }

    this.updateStatus('Recording stopped. Click Start to begin again.');
  }

  private reset() {
    this.session?.close();
    this.initSession();
    this.updateStatus('Session cleared.');
  }

  render() {
    const isConnected = this.status.includes('Recording') || this.status.includes('Opened');
    return html`
      <div>
        <video class="bg-video" autoplay muted loop playsinline>
          <source src="/background.mp4" type="video/mp4" />
        </video>
        <img class="logo" src="/logo.png" alt="Logo" />
        
        ${!this.isAuthenticated
          ? html`<div id="sign-in-container"></div>`
          : html`
              <div class="status-bar">
                <div class="status-dot ${isConnected ? 'connected' : ''}"></div>
                <span>${isConnected ? 'Connected' : 'Disconnected'}</span>
              </div>

              <div class="chat-container">
                <div class="chat-messages">
                  ${this.messages.map(
                    (msg) => html`
                      <div class="message ${msg.role}">
                        ${msg.text}
                      </div>
                    `,
                  )}
                </div>
                <div class="chat-input">
                  <input
                    type="text"
                    placeholder="Type a command..."
                    .value=${this.inputText}
                    @input=${(e: any) => (this.inputText = e.target.value)}
                    @keydown=${(e: any) => e.key === 'Enter' && this.sendMessage()}
                  />
                  <button @click=${this.sendMessage}>Send</button>
                </div>
              </div>
            `}
      </div>
    `;
  }

  private async sendMessage() {
    if (!this.inputText.trim() || !this.session) return;

    const text = this.inputText;
    this.inputText = '';
    this.messages = [...this.messages, {role: 'user', text}];

    try {
      // For text input in live session, we might need to use a different approach
      // checking if we can send client content
      this.session.send({clientContent: {turns: [{role: 'user', parts: [{text}]}], turnComplete: true}});
    } catch (e) {
      console.error('Failed to send text:', e);
    }
  }
}
