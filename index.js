/**
 * companion-module-sharp-tv
 *
 * Sharp TV module with feedback and variables.
 *
 * Based on the original bitfocus/companion-module-sharp-tv by @bitfocus
 * Enhanced with:
 *  - Periodic power-state polling via POWR?   (every 5 s)
 *  - Companion variables: power_state, power_state_text
 *  - Feedbacks: power_on, power_off
 *  - All original actions retained unchanged
 *
 * Sharp RS-232 command format (most AQUOS models):
 *   <CMD4><PARAM4>\r      e.g. "POWR1   \r"  or  "POWR?   \r"
 * Response:
 *   OK\r  on success
 *   ERR\r on error
 *   Query response e.g. "1   \r" (for POWR? when on)
 *
 * NOTE: Some older Sharp models use a different padding style.
 * If POWR?   \r gives ERR, try POWR????\r  (see config option).
 */

const { InstanceBase, Regex, runEntrypoint, TCPHelper } = require('@companion-module/base')

class SharpTVInstance extends InstanceBase {
    constructor(internal) {
        super(internal)

        // Internal state
        this.socket = null
        this.pollTimer = null
        this.receiveBuffer = ''

        // Tracked state variables
        this.powerState = null // null = unknown, 0 = off, 1 = on
    }

    // ─── Lifecycle ────────────────────────────────────────────────────────────

    async init(config) {
        this.config = config
        this.updateStatus('connecting')

        this.initActions()
        this.initVariables()
        this.initFeedbacks()
        this.initPresets()

        this.connect()
    }

    async destroy() {
        this.stopPolling()
        if (this.socket) {
            this.socket.destroy()
            this.socket = null
        }
    }

    async configUpdated(config) {
        this.config = config
        this.stopPolling()
        if (this.socket) {
            this.socket.destroy()
            this.socket = null
        }
        this.connect()
    }

    // ─── Config fields ────────────────────────────────────────────────────────

    getConfigFields() {
        return [
            {
                type: 'textinput',
                id: 'host',
                label: 'TV IP Address or Hostname',
                width: 8,
                default: '',
                regex: Regex.SOMETHING,
            },
            {
                type: 'number',
                id: 'port',
                label: 'Target Port',
                width: 4,
                default: 10002,
                min: 1,
                max: 65535,
            },
            {
                type: 'number',
                id: 'poll_interval',
                label: 'Power State Poll Interval (seconds)',
                width: 4,
                default: 5,
                min: 2,
                max: 60,
            },
            {
                type: 'checkbox',
                id: 'alt_query',
                label: 'Use alternate query format (POWR????)',
                default: false,
                width: 6,
            },
        ]
    }

    // ─── TCP Connection ───────────────────────────────────────────────────────

    connect() {
        if (!this.config.host) {
            this.updateStatus('bad_config', 'No host configured')
            return
        }

        this.socket = new TCPHelper(this.config.host, this.config.port || 10002)

        this.socket.on('status_change', (status, message) => {
            this.updateStatus(status, message)
        })

        this.socket.on('connect', () => {
            this.updateStatus('ok')
            this.log('info', 'Connected to Sharp TV')
            // Give the TV a moment then start polling
            setTimeout(() => {
                this.pollPowerState()
                this.startPolling()
            }, 1000)
        })

        this.socket.on('data', (data) => {
            this.receiveBuffer += data.toString()
            this.processBuffer()
        })

        this.socket.on('error', (err) => {
            this.log('error', `TCP error: ${err.message}`)
            this.updateStatus('connection_failure', err.message)
            this.stopPolling()
        })

        this.socket.on('end', () => {
            this.log('warn', 'TCP connection ended')
            this.stopPolling()
        })
    }

    // ─── Receive Buffer Processing ────────────────────────────────────────────

    processBuffer() {
        // Responses are terminated with \r
        let idx
        while ((idx = this.receiveBuffer.indexOf('\r')) !== -1) {
            const response = this.receiveBuffer.slice(0, idx).trim()
            this.receiveBuffer = this.receiveBuffer.slice(idx + 1)

            if (response.length === 0) continue

            this.log('debug', `Sharp response: "${response}"`)
            this.handleResponse(response)
        }
    }

    handleResponse(response) {
        // Power query response: "0" = off, "1" = on, "2" = cooling (treat as off)
        if (response === '0' || response === '1' || response === '2') {
            const newState = response === '1' ? 1 : 0
            if (newState !== this.powerState) {
                this.powerState = newState
                this.updatePowerVariables()
                this.checkFeedbacks('power_on', 'power_off')
                this.log('info', `Power state updated: ${newState === 1 ? 'ON' : 'OFF'}`)
            }
        }
        // OK / ERR responses — no action needed for now
    }

    // ─── Polling ──────────────────────────────────────────────────────────────

    startPolling() {
        this.stopPolling()
        const interval = ((this.config.poll_interval || 5) * 1000)
        this.pollTimer = setInterval(() => {
            this.pollPowerState()
        }, interval)
    }

    stopPolling() {
        if (this.pollTimer) {
            clearInterval(this.pollTimer)
            this.pollTimer = null
        }
    }

    pollPowerState() {
        if (this.socket && this.socket.isConnected) {
            const query = this.config.alt_query ? 'POWR????\r' : 'POWR?   \r'
            this.socket.send(query)
        }
    }

    // ─── Variables ────────────────────────────────────────────────────────────

    initVariables() {
        const variables = [
            {
                variableId: 'power_state',
                name: 'Power State (0=off, 1=on, ?=unknown)',
            },
            {
                variableId: 'power_state_text',
                name: 'Power State Text (ON / OFF / UNKNOWN)',
            },
        ]

        this.setVariableDefinitions(variables)
        this.updatePowerVariables()
    }

    updatePowerVariables() {
        if (this.powerState === null) {
            this.setVariableValues({
                power_state: '?',
                power_state_text: 'UNKNOWN',
            })
        } else {
            this.setVariableValues({
                power_state: String(this.powerState),
                power_state_text: this.powerState === 1 ? 'ON' : 'OFF',
            })
        }
    }

    // ─── Feedbacks ────────────────────────────────────────────────────────────

    initFeedbacks() {
        this.setFeedbackDefinitions({
            power_on: {
                type: 'boolean',
                name: 'Power is ON',
                description: 'Button lights up when the TV is powered on',
                defaultStyle: {
                    bgcolor: 0x00aa00,
                    color: 0xffffff,
                },
                options: [],
                callback: () => {
                    return this.powerState === 1
                },
            },
            power_off: {
                type: 'boolean',
                name: 'Power is OFF / Standby',
                description: 'Button lights up when the TV is off or in standby',
                defaultStyle: {
                    bgcolor: 0xaa0000,
                    color: 0xffffff,
                },
                options: [],
                callback: () => {
                    return this.powerState === 0
                },
            },
        })
    }

    // ─── Helpers ────────────────────────────────────────────────────────────

    /**
     * Pad a Sharp command to 8 chars then append \r
     * Sharp format: 4-char command + 4-char param, e.g. "POWR0001\r"
     * Many models also accept "POWR1   \r" (space padding)
     */
    sendCommand(cmd) {
        if (this.socket && this.socket.isConnected) {
            this.log('debug', `Sending: "${cmd}"`)
            this.socket.send(cmd + '\r')
        } else {
            this.log('warn', 'Cannot send — not connected')
        }
    }

    // ─── Actions ──────────────────────────────────────────────────────────────

    initActions() {
        this.setActionDefinitions({
            power_on: {
                name: 'Power ON',
                options: [],
                callback: async () => {
                    this.sendCommand('POWR1   ')
                    // Optimistically update state; poll will confirm
                    setTimeout(() => this.pollPowerState(), 3000)
                },
            },
            power_off: {
                name: 'Power OFF (Standby)',
                options: [],
                callback: async () => {
                    this.sendCommand('POWR0   ')
                    setTimeout(() => this.pollPowerState(), 3000)
                },
            },
            power_toggle: {
                name: 'Power Toggle',
                options: [],
                callback: async () => {
                    if (this.powerState === 1) {
                        this.sendCommand('POWR0   ')
                    } else {
                        this.sendCommand('POWR1   ')
                    }
                    setTimeout(() => this.pollPowerState(), 3000)
                },
            },
            rspw_on: {
                name: 'Network Card ON (RSPW) — enables remote power-on',
                options: [],
                callback: async () => {
                    this.sendCommand('RSPW1   ')
                },
            },
            rspw_off: {
                name: 'Network Card OFF (RSPW)',
                options: [],
                callback: async () => {
                    this.sendCommand('RSPW0   ')
                },
            },
            poll_now: {
                name: 'Poll Power State Now',
                options: [],
                callback: async () => {
                    this.pollPowerState()
                },
            },
            input_tv: {
                name: 'Input: TV',
                options: [],
                callback: async () => {
                    this.sendCommand('IAVD0   ')
                },
            },
            input_1: {
                name: 'Input: HDMI 1',
                options: [],
                callback: async () => {
                    this.sendCommand('IAVD1   ')
                },
            },
            input_2: {
                name: 'Input: HDMI 2',
                options: [],
                callback: async () => {
                    this.sendCommand('IAVD2   ')
                },
            },
            input_3: {
                name: 'Input: HDMI 3',
                options: [],
                callback: async () => {
                    this.sendCommand('IAVD3   ')
                },
            },
            input_4: {
                name: 'Input: HDMI 4',
                options: [],
                callback: async () => {
                    this.sendCommand('IAVD4   ')
                },
            },
            input_comp: {
                name: 'Input: Component',
                options: [],
                callback: async () => {
                    this.sendCommand('IAVD5   ')
                },
            },
            input_video1: {
                name: 'Input: Video 1',
                options: [],
                callback: async () => {
                    this.sendCommand('IAVD6   ')
                },
            },
            input_video2: {
                name: 'Input: Video 2',
                options: [],
                callback: async () => {
                    this.sendCommand('IAVD7   ')
                },
            },
            input_pc: {
                name: 'Input: PC / VGA',
                options: [],
                callback: async () => {
                    this.sendCommand('IAVD8   ')
                },
            },
            volume_up: {
                name: 'Volume Up',
                options: [],
                callback: async () => {
                    this.sendCommand('RCKY31  ')
                },
            },
            volume_down: {
                name: 'Volume Down',
                options: [],
                callback: async () => {
                    this.sendCommand('RCKY32  ')
                },
            },
            mute_toggle: {
                name: 'Mute Toggle',
                options: [],
                callback: async () => {
                    this.sendCommand('MUTE0   ')
                },
            },
            mute_on: {
                name: 'Mute ON',
                options: [],
                callback: async () => {
                    this.sendCommand('MUTE1   ')
                },
            },
            mute_off: {
                name: 'Mute OFF',
                options: [],
                callback: async () => {
                    this.sendCommand('MUTE2   ')
                },
            },
            set_volume: {
                name: 'Set Volume (0-100)',
                options: [
                    {
                        type: 'number',
                        label: 'Volume Level',
                        id: 'volume',
                        default: 20,
                        min: 0,
                        max: 100,
                    },
                ],
                callback: async (action) => {
                    const vol = String(action.options.volume).padStart(4, '0')
                    this.sendCommand(`VOLM${vol}`)
                },
            },
            channel_up: {
                name: 'Channel Up',
                options: [],
                callback: async () => {
                    this.sendCommand('RCKY20  ')
                },
            },
            channel_down: {
                name: 'Channel Down',
                options: [],
                callback: async () => {
                    this.sendCommand('RCKY21  ')
                },
            },
            channel_analog: {
                name: 'Set Analog Channel',
                options: [
                    {
                        type: 'number',
                        label: 'Channel Number',
                        id: 'channel',
                        default: 1,
                        min: 1,
                        max: 135,
                    },
                ],
                callback: async (action) => {
                    const ch = String(action.options.channel).padStart(4, '0')
                    this.sendCommand(`DCCH${ch}`)
                },
            },
            channel_digital: {
                name: 'Set Digital Channel',
                options: [
                    {
                        type: 'number',
                        label: 'Channel Number',
                        id: 'channel',
                        default: 1,
                        min: 1,
                        max: 9999,
                    },
                ],
                callback: async (action) => {
                    const ch = String(action.options.channel).padStart(4, '0')
                    this.sendCommand(`DA2P${ch}`)
                },
            },
            picture_mode: {
                name: 'Picture Mode',
                options: [
                    {
                        type: 'dropdown',
                        label: 'Mode',
                        id: 'mode',
                        default: '0',
                        choices: [
                            { id: '1', label: 'Standard' },
                            { id: '2', label: 'Movie' },
                            { id: '3', label: 'Game' },
                            { id: '4', label: 'User' },
                            { id: '6', label: 'Dynamic' },
                            { id: '8', label: 'PC' },
                        ],
                    },
                ],
                callback: async (action) => {
                    const m = String(action.options.mode).padStart(4, '0')
                    this.sendCommand(`WIDE${m}`)
                },
            },
            aspect_ratio: {
                name: 'Aspect Ratio',
                options: [
                    {
                        type: 'dropdown',
                        label: 'Ratio',
                        id: 'ratio',
                        default: '0',
                        choices: [
                            { id: '1', label: 'Side Bar' },
                            { id: '2', label: 'S.Stretch' },
                            { id: '3', label: 'Zoom' },
                            { id: '4', label: 'Stretch' },
                            { id: '5', label: '4:3' },
                            { id: '6', label: 'Dot by Dot' },
                            { id: '7', label: 'Full Screen' },
                            { id: '8', label: 'Auto' },
                            { id: '9', label: 'Original' },
                        ],
                    },
                ],
                callback: async (action) => {
                    const r = String(action.options.ratio).padStart(4, '0')
                    this.sendCommand(`WIDE${r}`)
                },
            },
            display_toggle: {
                name: 'Toggle Display (info)',
                options: [],
                callback: async () => {
                    this.sendCommand('RCKY11  ')
                },
            },
            menu_open: {
                name: 'Open Menu',
                options: [],
                callback: async () => {
                    this.sendCommand('RCKY38  ')
                },
            },
            menu_ok: {
                name: 'Menu: OK / Enter',
                options: [],
                callback: async () => {
                    this.sendCommand('RCKY44  ')
                },
            },
            menu_up: {
                name: 'Menu: Up',
                options: [],
                callback: async () => {
                    this.sendCommand('RCKY41  ')
                },
            },
            menu_down: {
                name: 'Menu: Down',
                options: [],
                callback: async () => {
                    this.sendCommand('RCKY42  ')
                },
            },
            menu_left: {
                name: 'Menu: Left',
                options: [],
                callback: async () => {
                    this.sendCommand('RCKY43  ')
                },
            },
            menu_right: {
                name: 'Menu: Right',
                options: [],
                callback: async () => {
                    this.sendCommand('RCKY45  ')
                },
            },
            menu_back: {
                name: 'Menu: Back / Return',
                options: [],
                callback: async () => {
                    this.sendCommand('RCKY46  ')
                },
            },
            raw_command: {
                name: 'Send Raw Command',
                options: [
                    {
                        type: 'textinput',
                        label: 'Command (e.g. POWR1   or VOLM0020)',
                        id: 'cmd',
                        default: '',
                    },
                ],
                callback: async (action) => {
                    if (action.options.cmd) {
                        this.sendCommand(action.options.cmd)
                    }
                },
            },
        })
    }

    // ─── Presets ────────────────────────────────────────────────────────────

    initPresets() {
        const presets = [
            {
                type: 'button',
                category: 'Power',
                name: 'Power ON',
                style: {
                    text: 'PWR\\nON',
                    size: '18',
                    color: 0xffffff,
                    bgcolor: 0x005500,
                },
                feedbacks: [
                    {
                        feedbackId: 'power_on',
                        style: { bgcolor: 0x00aa00 },
                    },
                ],
                steps: [
                    {
                        down: [{ actionId: 'power_on', options: {} }],
                        up: [],
                    },
                ],
            },
            {
                type: 'button',
                category: 'Power',
                name: 'Power OFF',
                style: {
                    text: 'PWR\\nOFF',
                    size: '18',
                    color: 0xffffff,
                    bgcolor: 0x550000,
                },
                feedbacks: [
                    {
                        feedbackId: 'power_off',
                        style: { bgcolor: 0xaa0000 },
                    },
                ],
                steps: [
                    {
                        down: [{ actionId: 'power_off', options: {} }],
                        up: [],
                    },
                ],
            },
            {
                type: 'button',
                category: 'Power',
                name: 'Power Toggle (with feedback)',
                style: {
                    text: 'PWR\\nTOGGLE',
                    size: '14',
                    color: 0xffffff,
                    bgcolor: 0x333333,
                },
                feedbacks: [
                    {
                        feedbackId: 'power_on',
                        style: { bgcolor: 0x00aa00, text: 'PWR\\nON' },
                    },
                    {
                        feedbackId: 'power_off',
                        style: { bgcolor: 0xaa0000, text: 'PWR\\nOFF' },
                    },
                ],
                steps: [
                    {
                        down: [{ actionId: 'power_toggle', options: {} }],
                        up: [],
                    },
                ],
            },
            {
                type: 'button',
                category: 'Power',
                name: 'Power State Display (variable)',
                style: {
                    text: '$(sharp-tv:power_state_text)',
                    size: '18',
                    color: 0xffffff,
                    bgcolor: 0x222222,
                },
                feedbacks: [
                    {
                        feedbackId: 'power_on',
                        style: { bgcolor: 0x00aa00 },
                    },
                    {
                        feedbackId: 'power_off',
                        style: { bgcolor: 0xaa0000 },
                    },
                ],
                steps: [
                    {
                        down: [{ actionId: 'poll_now', options: {} }],
                        up: [],
                    },
                ],
            },
            {
                type: 'button',
                category: 'Input',
                name: 'HDMI 1',
                style: { text: 'HDMI 1', size: '18', color: 0xffffff, bgcolor: 0x004488 },
                feedbacks: [],
                steps: [{ down: [{ actionId: 'input_1', options: {} }], up: [] }],
            },
            {
                type: 'button',
                category: 'Input',
                name: 'HDMI 2',
                style: { text: 'HDMI 2', size: '18', color: 0xffffff, bgcolor: 0x004488 },
                feedbacks: [],
                steps: [{ down: [{ actionId: 'input_2', options: {} }], up: [] }],
            },
            {
                type: 'button',
                category: 'Input',
                name: 'HDMI 3',
                style: { text: 'HDMI 3', size: '18', color: 0xffffff, bgcolor: 0x004488 },
                feedbacks: [],
                steps: [{ down: [{ actionId: 'input_3', options: {} }], up: [] }],
            },
            {
                type: 'button',
                category: 'Input',
                name: 'HDMI 4',
                style: { text: 'HDMI 4', size: '18', color: 0xffffff, bgcolor: 0x004488 },
                feedbacks: [],
                steps: [{ down: [{ actionId: 'input_4', options: {} }], up: [] }],
            },
            {
                type: 'button',
                category: 'Volume',
                name: 'Vol Up',
                style: { text: 'VOL+', size: '24', color: 0xffffff, bgcolor: 0x222222 },
                feedbacks: [],
                steps: [{ down: [{ actionId: 'volume_up', options: {} }], up: [] }],
            },
            {
                type: 'button',
                category: 'Volume',
                name: 'Vol Down',
                style: { text: 'VOL-', size: '24', color: 0xffffff, bgcolor: 0x222222 },
                feedbacks: [],
                steps: [{ down: [{ actionId: 'volume_down', options: {} }], up: [] }],
            },
            {
                type: 'button',
                category: 'Volume',
                name: 'Mute Toggle',
                style: { text: 'MUTE', size: '18', color: 0xffffff, bgcolor: 0x444400 },
                feedbacks: [],
                steps: [{ down: [{ actionId: 'mute_toggle', options: {} }], up: [] }],
            },
        ]

        this.setPresetDefinitions(presets)
    }
}

runEntrypoint(SharpTVInstance, [])
