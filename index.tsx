/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { GoogleGenAI, LiveServerMessage, Modality, Blob, Type } from '@google/genai';

// State variables
let scorecardCsv = '';
let additionalCsv1 = '';
let additionalCsv2 = '';
let referencePdfBase64 = '';
let isRecording = false;
let sessionPromise: Promise<any> | null = null;
let inputAudioContext: AudioContext;
let scriptProcessor: ScriptProcessorNode;
let mediaStream: MediaStream;
let mediaStreamSource: MediaStreamAudioSourceNode;

const ai = new GoogleGenAI({apiKey: process.env.API_KEY});

// DOM Elements
const scorecardFileInput = document.getElementById('scorecard-file') as HTMLInputElement;
const additionalCsv1FileInput = document.getElementById('additional-csv-1-file') as HTMLInputElement;
const additionalCsv2FileInput = document.getElementById('additional-csv-2-file') as HTMLInputElement;
const pdfFileInput = document.getElementById('pdf-file') as HTMLInputElement;

const scorecardFileName = document.getElementById('scorecard-file-name') as HTMLSpanElement;
const additionalCsv1FileName = document.getElementById('additional-csv-1-file-name') as HTMLSpanElement;
const additionalCsv2FileName = document.getElementById('additional-csv-2-file-name') as HTMLSpanElement;
const pdfFileName = document.getElementById('pdf-file-name') as HTMLSpanElement;

const sfReportInput = document.getElementById('sf-report-input') as HTMLTextAreaElement;
const directorChatsInput = document.getElementById('director-chats-input') as HTMLTextAreaElement;
const additionalCommentsInput = document.getElementById('additional-comments-input') as HTMLTextAreaElement;

const recordButton = document.getElementById('record-button') as HTMLButtonElement;
const stopButton = document.getElementById('stop-button') as HTMLButtonElement;
const recordingStatus = document.getElementById('recording-status') as HTMLSpanElement;

const generateButton = document.getElementById('generate-button') as HTMLButtonElement;
const copyButton = document.getElementById('copy-button') as HTMLButtonElement;
const reportOutput = document.getElementById('report-output') as HTMLDivElement;
const loadingOverlay = document.getElementById('loading-overlay') as HTMLDivElement;

const toneToggle = document.getElementById('tone-toggle') as HTMLInputElement;
const lengthToggle = document.getElementById('length-toggle') as HTMLInputElement;

// Insights Panel Elements
const insightsPanel = document.getElementById('ai-insights-panel') as HTMLDivElement;
const insightsLoadingOverlay = document.getElementById('insights-loading-overlay') as HTMLDivElement;
const aiScore = document.getElementById('ai-score') as HTMLSpanElement;
const recommendationsContainer = document.getElementById('recommendations-container') as HTMLDivElement;


// --- File Handling ---
const handleFileChange = (event: Event, targetVar: 'scorecard' | 'additionalCsv1' | 'additionalCsv2') => {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) {
        if (targetVar === 'scorecard') {
            scorecardCsv = '';
            scorecardFileName.textContent = '';
        } else if (targetVar === 'additionalCsv1') {
            additionalCsv1 = '';
            additionalCsv1FileName.textContent = '';
        } else {
            additionalCsv2 = '';
            additionalCsv2FileName.textContent = '';
        }
        return;
    }

    if (targetVar === 'scorecard') {
        scorecardFileName.textContent = file.name;
    } else if (targetVar === 'additionalCsv1') {
        additionalCsv1FileName.textContent = file.name;
    } else {
        additionalCsv2FileName.textContent = file.name;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
        const text = e.target?.result as string;
        if (targetVar === 'scorecard') {
            scorecardCsv = text;
        } else if (targetVar === 'additionalCsv1') {
            additionalCsv1 = text;
        } else {
            additionalCsv2 = text;
        }
    };
    reader.onerror = () => {
        console.error("Failed to read file");
        reportOutput.textContent = `Error: Failed to read ${file.name}.`;
    };
    reader.readAsText(file);
};

const handlePdfFileChange = (event: Event) => {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) {
        referencePdfBase64 = '';
        pdfFileName.textContent = '';
        return;
    }

    pdfFileName.textContent = file.name;

    const reader = new FileReader();
    reader.onload = (e) => {
        const dataUrl = e.target?.result as string;
        referencePdfBase64 = dataUrl.split(',')[1];
    };
    reader.onerror = () => {
        console.error("Failed to read PDF file");
        reportOutput.textContent = `Error: Failed to read ${file.name}.`;
    };
    reader.readAsDataURL(file);
};


// --- Audio Transcription ---

/** Encodes raw audio data (PCM) into a Base64 string. */
function encode(bytes: Uint8Array): string {
  let binary = '';
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/** Creates a Blob object for the Gemini API from raw audio data. */
function createBlob(data: Float32Array): Blob {
    const l = data.length;
    const int16 = new Int16Array(l);
    for (let i = 0; i < l; i++) {
        int16[i] = data[i] * 32768;
    }
    return {
        data: encode(new Uint8Array(int16.buffer)),
        mimeType: 'audio/pcm;rate=16000',
    };
}

const startRecording = async () => {
    if (isRecording) return;
    try {
        mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        isRecording = true;
        updateRecordingUI();

        let currentTranscription = '';

        sessionPromise = ai.live.connect({
            model: 'gemini-2.5-flash-native-audio-preview-09-2025',
            callbacks: {
                onopen: () => {
                    // FIX: Cast window to any to allow for webkitAudioContext for older browser compatibility.
                    inputAudioContext = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
                    mediaStreamSource = inputAudioContext.createMediaStreamSource(mediaStream);
                    scriptProcessor = inputAudioContext.createScriptProcessor(4096, 1, 1);
                    
                    scriptProcessor.onaudioprocess = (audioProcessingEvent) => {
                        if (!isRecording) return;
                        const inputData = audioProcessingEvent.inputBuffer.getChannelData(0);
                        const pcmBlob = createBlob(inputData);
                        sessionPromise?.then((session) => {
                            session.sendRealtimeInput({ media: pcmBlob });
                        });
                    };

                    mediaStreamSource.connect(scriptProcessor);
                    scriptProcessor.connect(inputAudioContext.destination);
                },
                onmessage: async (message: LiveServerMessage) => {
                    if (message.serverContent?.inputTranscription) {
                        const text = message.serverContent.inputTranscription.text;
                        currentTranscription += text;
                        additionalCommentsInput.value = currentTranscription;
                    }
                     if (message.serverContent?.turnComplete) {
                        additionalCommentsInput.value = currentTranscription;
                    }
                },
                onerror: (e: ErrorEvent) => {
                    console.error('Live session error:', e);
                    reportOutput.textContent = 'An error occurred during audio recording.';
                    stopRecording();
                },
                onclose: (e: CloseEvent) => {
                    console.log('Live session closed');
                },
            },
            config: {
                responseModalities: [Modality.AUDIO], // Required, but we ignore the audio output
                inputAudioTranscription: {},
            },
        });

    } catch (err) {
        console.error('Failed to get user media', err);
        reportOutput.textContent = 'Error: Microphone access denied. Please allow microphone permissions in your browser settings.';
        isRecording = false;
        updateRecordingUI();
    }
};

const stopRecording = () => {
    if (!isRecording) return;
    
    isRecording = false;
    updateRecordingUI();

    if (mediaStream) {
        mediaStream.getTracks().forEach(track => track.stop());
    }
    if (scriptProcessor) {
        scriptProcessor.disconnect();
    }
    if (mediaStreamSource) {
        mediaStreamSource.disconnect();
    }
    if (inputAudioContext && inputAudioContext.state !== 'closed') {
        inputAudioContext.close();
    }
    
    if (sessionPromise) {
        sessionPromise.then(session => session.close());
        sessionPromise = null;
    }
};

const updateRecordingUI = () => {
    if (isRecording) {
        recordButton.style.display = 'none';
        stopButton.style.display = 'inline-flex';
        recordingStatus.textContent = 'Recording...';
        recordingStatus.classList.add('recording');
        additionalCommentsInput.placeholder = 'Transcribed text will appear here...';
        additionalCommentsInput.disabled = true;
    } else {
        recordButton.style.display = 'inline-flex';
        stopButton.style.display = 'none';
        recordingStatus.textContent = '';
        recordingStatus.classList.remove('recording');
        additionalCommentsInput.placeholder = 'Add your final thoughts, or use the voice recorder...';
        additionalCommentsInput.disabled = false;
    }
};

// --- Report Generation ---

const generateInsights = async (reportText: string) => {
    insightsLoadingOverlay.classList.remove('hidden');
    recommendationsContainer.innerHTML = '';
    aiScore.textContent = '--';

    const insightsPrompt = `You are an expert executive coach who specializes in refining CEO-level communications.
Analyze the following weekly report. Your task is to provide a critical evaluation focused on its effectiveness for a CEO audience.

Based on the report provided below, do the following:
1.  **Score:** Provide a numerical score from 0 to 100 representing the report's overall effectiveness, clarity, and strategic value.
2.  **Insights & Recommendations:** Provide concise, actionable feedback. Structure your feedback under the following headings:
    *   **Path to 100%:** What specific changes would elevate this report to a perfect score?
    *   **What's Lacking:** What crucial elements of strategic context or analysis are not fully developed?
    *   **What's Missing:** Are there any obvious gaps in information (e.g., financial impact, forward-looking risks)?
    *   **Not High-Level Enough:** Identify parts of the report that are too tactical or operational and should be more strategic.

**Report to Analyze:**
---
${reportText}
---

Return your analysis as a JSON object. Do not include any other text or markdown formatting.
`;

    try {
        const response = await ai.models.generateContent({
            model: 'gemini-2.5-flash',
            contents: insightsPrompt,
            config: {
                responseMimeType: 'application/json',
                responseSchema: {
                    type: Type.OBJECT,
                    properties: {
                        score: { type: Type.NUMBER },
                        recommendations: {
                            type: Type.OBJECT,
                            properties: {
                                pathTo100: { type: Type.STRING, description: "What specific changes would elevate this report to a perfect score?" },
                                lacking: { type: Type.STRING, description: "What crucial elements of strategic context or analysis are not fully developed?" },
                                missing: { type: Type.STRING, description: "Are there any obvious gaps in information (e.g., financial impact, forward-looking risks)?" },
                                notHighLevel: { type: Type.STRING, description: "Identify parts of the report that are too tactical or operational and should be more strategic." },
                            },
                        },
                    },
                },
            },
        });

        const insights = JSON.parse(response.text);
        aiScore.textContent = `${insights.score}%`;

        const { pathTo100, lacking, missing, notHighLevel } = insights.recommendations;
        
        recommendationsContainer.innerHTML = `
            <h4>Path to 100%</h4>
            <p>${pathTo100}</p>
            <h4>What's Lacking</h4>
            <p>${lacking}</p>
            <h4>What's Missing</h4>
            <p>${missing}</p>
            <h4>Not High-Level Enough</h4>
            <p>${notHighLevel}</p>
        `;

    } catch (error) {
        console.error("Error generating insights:", error);
        recommendationsContainer.innerHTML = `<p>An error occurred while analyzing the report. Please try again.</p>`;
    } finally {
        insightsLoadingOverlay.classList.add('hidden');
    }
}


const generateReport = async () => {
    loadingOverlay.classList.remove('hidden');
    insightsPanel.classList.add('hidden'); // Hide old insights
    generateButton.disabled = true;
    generateButton.textContent = 'Generating...';

    const toneValue = toneToggle.checked ? 'Spartan' : 'Insightful';
    const lengthValue = lengthToggle.checked ? 'Elaborate' : 'Concise';

    // Check for prioritized sections
    const prioritizedSections: string[] = [];
    document.querySelectorAll<HTMLInputElement>('.priority-checkbox:checked').forEach(checkbox => {
        prioritizedSections.push(checkbox.dataset.section as string);
    });

    let priorityInstruction = '';
    if (prioritizedSections.length > 0) {
        priorityInstruction = `
**PRIORITY FOCUS:** The user has specifically requested to prioritize the following sections. Give these sections extra detail, depth, and emphasis in your synthesis: **${prioritizedSections.join(', ')}**.
`;
    }

    const prompt = `You are an expert executive assistant creating a weekly report for a CEO. Your tone must be insightful, deep, effective, clear, concise, specific, accurate, and embody a "10x leader voice". Find resolutions and remove all irrelevant information or noise. The CEO must be able to read it in 5-8 minutes.
${priorityInstruction}
**CRITICAL: Elevate the narrative for a CEO audience by following these rules:**

*   **Executive Narrative First:** Begin each section with a clear business impact statement. Always link activities to company goals: revenue growth, risk reduction, compliance, customer experience, or efficiency.
*   **Quantify Outcomes:** For every win or risk, add numbers: % saved, $ avoided, time reduced, risk exposure quantified. For example: “Migration from Conga to HIC saves ~$250K annually in licensing and support costs.”
*   **Elevate Beyond Tactics:** Do not list tactical deliverables (e.g., “field usage review complete”). Reframe them as strategic outcomes (e.g., “raised Security Health Check to 85%, reducing compliance risk and strengthening audit readiness”).
*   **Remove Individual Names:** Replace names with team, leadership, or function unless an individual’s decision has CEO-level impact. For example: “Management is leading a process overhaul,” not “Richard Calvo initiated a process overhaul.”
*   **"What I Need from CEO" = Decisions, Not Updates:** Frame each ask as a strategic choice with implications. For example: “Decision on DevOps tool (Sweep vs Gearset) → impacts Q4 roadmap delivery, vendor costs, and release speed.” End each point with: "Are we aligned? If not, I will schedule time with Lez."
*   **Forward-Looking Lens:** Add 1–2 forward-looking risks or opportunities each week (e.g., emerging tech, competitive pressures, talent availability).
*   **"Next Week Focus" = Strategic Moves:** Limit to 2–3 high-level, forward-looking items. Phrase them as business value outcomes, not tasks. For example: “Roll out RingCentral upgrade → reduces manual sales work by 30%,” not “Deploy RC package to prod.”

**KEY DIRECTIVE:** Keep the Director Template structure below 100% intact, but upgrade the content to a CEO-first, financial and strategic narrative. Everything must be scannable in under 5 minutes, quantified where possible, and tied to business impact.

Synthesize all the provided data into a polished report that is ready to be pasted into a document. Follow the exact format and structure of the sample below. Use the same emoji markers (📊, 📈, ✅, ❌, 👥, ⚠️, 🎯, ➤, 👏, 🔜). Make sure to use markdown for bolding key labels like "Goal:", "Actual:", "Root Cause:", etc.

**Sample Report Format:**

📊 Weekly Update – [Department/Function] (Week ending [Date])

📈 **Metrics** 
✅ **Top-Performing Metric:** [Metric Name]
**Goal:** [Goal] | **Actual:** [Actual] | **Trend:** [Trend Description]
**Why it Worked:** [Explanation]
**Insight:** [Key takeaway or learning]

✅ **Rescued Metric:** [Metric Name]
**Goal:** [Goal] | **Actual This Week:** [Actual] | **Trend:** [Trend Description]
**Key Drivers:** [Factors contributing to the rescue]

❌ **Off-Track Metric:** [Metric Name]
**Goal:** [Goal] | **Actual:** [Actual] | **Trend:** [Trend Description]
**Root Cause:** [Detailed reason for being off-track]
**People/Process Solution:** [Specific action plan with owner and timeline]
 
👥 **People**
✅ [Key update about team development, achievements, or milestones.]
✅ [Another key update regarding performance, accountability, or staffing.]
✅ [Update on team culture, morale, or any personnel changes (e.g., PTO, sick leave).]

⚠️ **Issues / Risks**
✅ **[Issue/Risk Name]**
[Description of the issue, its impact, and the mitigation plan. e.g., "Fix in motion: ..."]
✅ **[Issue/Risk Name (e.g., Near Miss)]**
[Description of the issue, its impact, and the mitigation plan.]

🎯 **Current Priorities (Rocks, Commitments & Deliverables)**
✅ **[Project/Rock Name]** ([Status, e.g., Done]): [Brief update on progress and outcome.]
✅ **[Project/Rock Name]:** [Brief update on progress and outcome.]

➤ **What I Need from CEO**
✅ **[Topic for CEO Alignment (e.g., Salesforce Leadership Roles)]**
**DTI explanation:** [Provide context and your professional recommendation.]
**For CEO:** [Pose a clear, direct question for the CEO to answer. e.g., "Do you agree with this model?"]

👏 **Key Wins**
[Summarize 1-3 major achievements for the week. Use full sentences. This should not be a list of tasks but a summary of impactful wins.]

🔜 **Next Week Focus**
[List the top 2-3 measurable priorities for the upcoming week. Use bullet points or a numbered list.]

---
**Input Data to Synthesize:**

1.  **Weekly Scorecard CSV Data:**
    \`\`\`csv
    ${scorecardCsv || 'Not provided.'}
    \`\`\`

2.  **Additional Report 1 CSV Data:**
    \`\`\`csv
    ${additionalCsv1 || 'Not provided.'}
    \`\`\`

3.  **Additional Report 2 CSV Data:**
    \`\`\`csv
    ${additionalCsv2 || 'Not provided.'}
    \`\`\`

4.  **Department Weekly report paste here:**
    ${sfReportInput.value || 'Not provided.'}

5.  **Director Notes Transcripts:**
    ${directorChatsInput.value || 'Not provided.'}

6.  **Additional Comments from Director:**
    ${additionalCommentsInput.value || 'Not provided.'}
    
7.  **Reference PDF Document:**
    ${referencePdfBase64 ? 'A PDF document has been attached for additional context. Please analyze its contents to inform your report.' : 'Not provided.'}


**Output Customization:**
- **Tone:** ${toneValue}
- **Length:** ${lengthValue}

Now, generate the complete and polished weekly report based on all the input data, strictly adhering to the sample format provided. Ensure the date in the subject line is for the current week. Do not include the "Input Data to Synthesize" or "Output Customization" sections in your final response.
`;

    try {
        const parts: any[] = [{ text: prompt }];
        if (referencePdfBase64) {
            parts.push({
                inlineData: {
                    mimeType: 'application/pdf',
                    data: referencePdfBase64,
                },
            });
        }
        
        const response = await ai.models.generateContent({
            model: 'gemini-2.5-flash',
            contents: { parts: parts },
        });
        const reportText = response.text;
        // Simple markdown to HTML for bolding.
        const reportHtml = reportText.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
        reportOutput.innerHTML = reportHtml;
        
        // After generating the report, get the insights
        insightsPanel.classList.remove('hidden');
        await generateInsights(reportText);


    } catch (error) {
        console.error("Error generating report:", error);
        reportOutput.textContent = "An error occurred while generating the report. Please check the console for details.";
    } finally {
        loadingOverlay.classList.add('hidden');
        generateButton.disabled = false;
        generateButton.textContent = 'Generate Report';
    }
};

// --- UI Actions ---
const copyToClipboard = () => {
    if (!reportOutput.innerText) return;
    navigator.clipboard.writeText(reportOutput.innerText)
        .then(() => {
            const originalText = copyButton.innerHTML;
            copyButton.innerHTML = 'Copied!';
            setTimeout(() => {
                copyButton.innerHTML = originalText;
            }, 2000);
        })
        .catch(err => {
            console.error('Failed to copy text: ', err);
        });
};


// --- Initialization ---
const init = () => {
    scorecardFileInput.addEventListener('change', (e) => handleFileChange(e, 'scorecard'));
    additionalCsv1FileInput.addEventListener('change', (e) => handleFileChange(e, 'additionalCsv1'));
    additionalCsv2FileInput.addEventListener('change', (e) => handleFileChange(e, 'additionalCsv2'));
    pdfFileInput.addEventListener('change', handlePdfFileChange);
    generateButton.addEventListener('click', generateReport);
    copyButton.addEventListener('click', copyToClipboard);
    recordButton.addEventListener('click', startRecording);
    stopButton.addEventListener('click', stopRecording);
    toneToggle.addEventListener('change', generateReport);
    lengthToggle.addEventListener('change', generateReport);
};

init();