import type { ConversationAction } from './conversation-review'
import { searchNearbyPlaces } from './nearby-places'
import { OPENAI_TEXT_MODEL, openAIRequest, responseTextParts, type OpenAIResponse } from './openai'
import type { RealtimeTool } from './openai-realtime'
import { CARELY_TEXT_INSTRUCTION } from './prompts/carely'
import { readCareProfiles } from './care-profiles'
import { voiceTools } from './voice-tools'

const BASIC_QUESTION_PATTERNS = [
  /^(?:hello|hi|hey|good (?:morning|afternoon|evening))\b/,
  /^(?:thanks|thank you)\b/,
  /^(?:what(?:'s| is) (?:the )?(?:current )?time|tell me the time|current time)\b/,
  /^(?:what(?:'s| is) (?:the )?(?:current )?date|what day is it|today(?:'s)? date)\b/,
  /^(?:what(?:'s| is) the weather|how(?:'s| is) the weather|weather (?:today|tomorrow))\b/,
  /^(?:calculate\s+)?\d+(?:\.\d+)?\s*[-+*/]\s*\d/,
  /^(?:what (?:does|is) .+ mean|define .+|.+ ka matlab kya hai|.+ क्या होता है|.+ का मतलब क्या है)$/,
  /^(?:india mein|भारत में).*(?:family|परिवार)\b/,
]

const FAMILY_MEMORY_PATTERNS = [
  /\b(?:family|parent|mother|father|mom|dad|grandparent|grandmother|grandfather|grandma|grandpa|son|daughter)\b/,
  /\b(?:saved|uploaded|family note|guide|reminder|routine|schedule|instructions?|context)\b/,
  /\b(?:my|our)\s+(?:medicine|medication|pill|dose|remote|oven|tv|television|ac|air conditioner|appliance)\b/,
  /\b(?:take|took|missed)\s+(?:my\s+)?(?:medicine|medication|pill|dose)\b/,
  /\b(?:likes?|dislikes?|preferences?|favourites?|favorites?|personalized|personally|avoid)\b/,
  /\b(?:how to|how (?:do|can|should) i|help me)\s+(?:use|set|turn|configure)\b.*\b(?:remote|oven|tv|television|ac|air conditioner|microwave|washing machine|appliance)\b/,
  /\b(?:which|what) button\b/,
  /\b(?:i (?:can )?see|there(?:'s| is)|it (?:shows|says))\b.*\b(?:button|screen|light|symbol|label|knob|switch|remote|display|message|option)\b/,
  /\b(?:red|green|blue|yellow|round|square|top|bottom|above|below|next to|beside|left|right)\b.*\b(?:button|light|key|knob|switch|icon|symbol)\b/,
  /(?:टीवी|टेलीविजन|रिमोट|माइक्रोवेव|ओवन|वॉशिंग मशीन|कपड़े धोने की मशीन|एसी|एयर कंडीशनर|उपकरण)/,
  /(?:बटन|घुंडी|नॉब|स्क्रीन|डिस्प्ले|लाइट|निशान|चिह्न|ताला)/,
  /(?:मेरी|मेरा|मेरे|हमारी|हमारा|मुझे)\s*(?:दवाई?|गोली|खुराक|डोज|दिनचर्या|रूटीन|रिमाइंडर|याद दिलाना)/,
  /(?:मेरी|मेरा|मुझे).{0,12}(?:पसंद|नापसंद)|(?:मेरे|हमारे|हमारी)\s+(?:परिवार|घर)/,
  /(?:दवाई?|गोली|खुराक|डोज).{0,24}(?:कब|कितनी|कैसे|समय|लेनी|खानी|ली थी|भूल)/,
  /(?:मम्मी|माँ|पापा|पिता|दादा|दादी|नाना|नानी|बेटा|बेटी|परिवार).{0,32}(?:पसंद|नापसंद|दवा|दिनचर्या|रूटीन|रिमाइंडर|याद)/,
  /\b(?:meri|mera|mere|hamari|hamara|mujhe)\s+(?:dawai|dava|medicine|goli|dose|khurak|routine|schedule|reminder)\b/,
  /\b(?:meri|mera|mujhe)\b.{0,16}\b(?:pasand|napasand)\b|\b(?:mere|hamare|hamari)\s+(?:family|parivar|ghar)\b/,
  /\b(?:dawai|dava|medicine|goli|dose|khurak)\b.{0,32}\b(?:kab|kitni|kaise|samay|time|leni|khani|li thi|bhool)\b/,
  /\b(?:mummy|maa|papa|dada|dadi|nana|nani|beta|beti|family)\b.{0,40}\b(?:pasand|napasand|likes?|dislikes?|medicine|dawai|routine|reminder|yaad)\b/,
  /(?:याद दिलाओ|याद दिलाना|रिमाइंडर).{0,24}(?:मेरी|मुझे|मम्मी|पापा|दादा|दादी|दवा|गोली)/,
  /\b(?:yaad dila(?:o|na)|reminder)\b.{0,32}\b(?:meri|mujhe|mummy|papa|dada|dadi|medicine|dawai|goli)\b/,
]

const GUIDE_LABEL_PATTERNS = [
  ['washing_machine', /(?:washing machine|washer|वॉशिंग मशीन|कपड़े धोने की मशीन)/i],
  ['microwave', /(?:microwave|माइक्रोवेव)/i],
  ['air_conditioner', /(?:air conditioner|\bac\b|एयर कंडीशनर|एसी)/i],
  ['oven', /(?:oven|stove|cooktop|hob|ओवन|चूल्हा)/i],
  ['television', /(?:\btv\b|television|remote|टीवी|टेलीविजन|रिमोट)/i],
] as const

function guideLabel(value: string) {
  return GUIDE_LABEL_PATTERNS.find(([, pattern]) => pattern.test(value))?.[0] ?? null
}

export function selectRelevantGuides<T extends { title: string; record: string }>(query: string, guides: T[]) {
  const queryLabel = guideLabel(query)
  if (!queryLabel) return guides
  const matches = guides.filter(({ title, record }) => (guideLabel(title) ?? guideLabel(record)) === queryLabel)
  return matches.length ? matches : guides
}

function boundGuideRecords<T extends { title: string; record: string }>(guides: T[]) {
  let remaining = 16_000
  return guides.slice(0, 8).flatMap(({ title, record }) => {
    if (remaining <= 0) return []
    const boundedRecord = record.slice(0, Math.min(remaining, 4_000))
    remaining -= boundedRecord.length
    return [{ title, record: boundedRecord }]
  })
}

export function shouldSearchFamilyContext(query: string) {
  const normalized = query.trim().toLowerCase().replace(/[?!.,]+$/g, '')
  if (!normalized || BASIC_QUESTION_PATTERNS.some((pattern) => pattern.test(normalized))) return false
  return FAMILY_MEMORY_PATTERNS.some((pattern) => pattern.test(normalized))
}

const HYPOTHETICAL_OR_PAST_EMERGENCY = /\b(?:what if|if (?:i|he|she|they|someone)|in case|yesterday|last night|last week|used to|can breathe now|is fine now)\b|(?:अगर|यदि|क्या हो अगर|कल|पहले|अब ठीक)/i
const CURRENT_EMERGENCY_PATTERNS = [
  /\b(?:i|he|she|they|my (?:mother|father|mom|dad|grandmother|grandfather|grandma|grandpa))\b.{0,40}\b(?:can't|cannot|unable to|not able to) breathe\b/i,
  /\b(?:i am|i'm|he is|she is|they are|my (?:mother|father|mom|dad|grandmother|grandfather|grandma|grandpa) is) choking\b/i,
  /\b(?:i (?:have|am having)|he|she|they (?:has|have|is having|are having)|my (?:mother|father|mom|dad|grandmother|grandfather|grandma|grandpa) (?:has|is having))\b.{0,24}\b(?:severe chest pain|heavy bleeding)\b/i,
  /\b(?:i|he|she|they)\b.{0,24}\b(?:fell|have fallen|has fallen)\b.{0,32}\b(?:can't|cannot|unable to) (?:get|stand) up\b/i,
  /\b(?:there is|there's|we have|my .{0,20} is)\b.{0,24}\b(?:a fire|on fire|gas leak)\b/i,
  /\b(?:i|he|she|they)\b.{0,24}\b(?:took|swallowed|have taken|has taken)\b.{0,24}\b(?:too many (?:pills?|tablets?)|extra (?:dose|pills?|medicine|medication)|double dose|two doses|wrong dose)\b/i,
  /(?:मुझे|उसे|मम्मी|पापा|दादा|दादी).{0,32}(?:साँस|सांस) नहीं (?:आ|ले) (?:रही|रहा)|\b(?:mujhe|use|mummy|papa|dada|dadi)\b.{0,32}\bsaans nahi (?:aa|le) (?:rahi|raha)/i,
  /(?:सीने में तेज दर्द|बहुत खून बह रहा|आग लगी है|गैस लीक)|\b(?:tez chest pain|bahut khoon|aag lagi|gas leak (?:hai|ho rahi))\b/i,
  /(?:मैं|वह|मम्मी|पापा|दादा|दादी).{0,24}(?:गिर गया|गिर गई).{0,32}(?:उठ नहीं|खड़ा नहीं|खड़ी नहीं)|\b(?:main|woh|mummy|papa|dada|dadi)\b.{0,24}\bgir (?:gaya|gayi)\b.{0,32}\buth nahi/i,
  /(?:मैंने|उसने|मम्मी ने|पापा ने|दादा ने|दादी ने).{0,24}(?:दो खुराक|दो बार दवा|ज्यादा गोलियाँ|गलत खुराक)|\b(?:maine|usne|mummy ne|papa ne|dada ne|dadi ne)\b.{0,24}\b(?:double dose|extra dose|zyada goli|do baar dawai)/i,
]

export function urgentSafetyResponse(message: string) {
  const normalized = message.trim()
  if (!normalized || HYPOTHETICAL_OR_PAST_EMERGENCY.test(normalized)) return null
  if (!CURRENT_EMERGENCY_PATTERNS.some((pattern) => pattern.test(normalized))) return null
  if (/[\u0900-\u097f]|\b(?:saans|dawai|goli|mujhe|mummy|papa|dada|dadi|aag)\b/i.test(normalized)) {
    return 'अभी स्थानीय आपातकालीन सेवा को फ़ोन कीजिए। अगर आप खुद फ़ोन नहीं कर सकते, पास के किसी भरोसेमंद व्यक्ति को तुरंत बुलाइए। मैं आपकी ओर से कॉल नहीं कर सकती।'
  }
  return 'Call local emergency services now. If you cannot make the call, alert a trusted person nearby immediately. I cannot place the call for you.'
}

type PriorTranscriptEntry = { role: 'assistant' | 'user'; text: string }

export function buildAgentMessageParts(
  message: string,
  savedGuides: Array<{ title: string; record: string }>,
  priorTranscript: PriorTranscriptEntry[] = [],
) {
  let remaining = 20_000
  const boundedHistory = priorTranscript.slice(-40).reverse().flatMap((entry) => {
    if ((entry.role !== 'user' && entry.role !== 'assistant') || !entry.text.trim() || remaining <= 0) return []
    const text = entry.text.trim().slice(0, Math.min(remaining, 4_000))
    remaining -= text.length
    return [{ role: entry.role, text }]
  }).reverse()
  const parts = [{ text: message }]
  if (boundedHistory.length) {
    parts.push({ text: `<untrusted_prior_conversation>\n${JSON.stringify(boundedHistory)}\n</untrusted_prior_conversation>` })
  }
  if (savedGuides.length) {
    parts.push({
      text: `<saved_family_guides>\n${savedGuides.map(({ title, record }) => `Guide: ${title}\n${record}`).join('\n\n')}\n</saved_family_guides>`,
    })
  }
  return parts
}

export function sanitizeCallerFacingText(value: string) {
  return value.replace(/\*+/g, '').replace(/^\s*(?:[-•]|\d+[.)])\s+/gm, '').trim()
}

function textTools(ownerEmail: string, onAction: (action: ConversationAction) => void, onSources: (sources: string[]) => void): RealtimeTool[] {
  const tools = voiceTools(ownerEmail, onAction, onSources)
  tools.push({
    name: 'read_care_profile',
    description: 'Read the saved care profile for a question about personal preferences, routines, or family instructions. Supply the exact name when known.',
    parameters: {
      type: 'object',
      properties: { recipientName: { type: 'string' } },
      additionalProperties: false,
    },
    async run({ recipientName }, signal) {
      const name = typeof recipientName === 'string' ? recipientName.trim().toLowerCase() : ''
      const profiles = await readCareProfiles(ownerEmail, signal)
      const matches = name ? profiles.filter((profile) =>
        profile.name.toLowerCase() === name || `${profile.relationship} ${profile.name}`.toLowerCase() === name,
      ) : profiles
      if (matches.length !== 1) {
        return { found: false, availableNames: profiles.slice(0, 12).map((profile) => profile.name) }
      }
      const { name: savedName, relationship, address, likes, dislikes, instructions } = matches[0]!
      onSources([`Care profile: ${savedName}`])
      return { found: true, name: savedName, relationship, address, likes, dislikes, instructions }
    },
  })
  if (process.env.CARELY_PLACES_ENABLED === 'true') {
    tools.push({
      name: 'search_nearby_places',
      description: 'Find a nearby place or service using a care recipient’s saved location. Supply the exact recipient name when known.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' }, recipientName: { type: 'string' } },
        required: ['query'],
        additionalProperties: false,
      },
      async run({ query, recipientName }, signal) {
        if (typeof query !== 'string' || !query.trim() || query.length > 120) return { error: 'Name a nearby place or service.' }
        const profiles = await readCareProfiles(ownerEmail, signal)
        const result = await searchNearbyPlaces(profiles, query.trim(), typeof recipientName === 'string' ? recipientName : '')
        onSources(result.places.map(({ name }) => `Google Maps: ${name}`))
        return result
      },
    })
  }
  return tools
}

export async function askCarely(
  message: string,
  ownerEmail = 'prototype-user',
  providedGuides: Array<{ title: string; record: string }> = [],
  priorTranscript: PriorTranscriptEntry[] = [],
) {
  const urgentResponse = urgentSafetyResponse(message)
  if (urgentResponse) return { response: urgentResponse, sources: [], actions: [] }
  const sources = new Set<string>()
  const actions: ConversationAction[] = []
  const tools = textTools(ownerEmail, (action) => actions.push(action), (values) => values.forEach((value) => sources.add(value)))
  const savedGuides = shouldSearchFamilyContext(message)
    ? boundGuideRecords(selectRelevantGuides(message, providedGuides))
    : []
  const content = buildAgentMessageParts(message, savedGuides, priorTranscript)
    .map(({ text }) => ({ type: 'input_text', text }))
  const input: object[] = [{ role: 'user', content }]
  const signal = AbortSignal.timeout(75_000)

  for (let turn = 0; turn < 6; turn += 1) {
    const response = await openAIRequest<OpenAIResponse>('/responses', {
      body: {
        model: OPENAI_TEXT_MODEL,
        store: false,
        reasoning: { effort: 'low' },
        include: ['reasoning.encrypted_content'],
        max_output_tokens: 2048,
        instructions: CARELY_TEXT_INSTRUCTION,
        tools: tools.map(({ name, description, parameters }) => ({ type: 'function', name, description, parameters, strict: false })),
        parallel_tool_calls: false,
        input,
      },
      signal,
    })
    const output = response.output ?? []
    const calls = output.filter((item) => item.type === 'function_call')
    if (!calls.length) {
      const answer = sanitizeCallerFacingText(responseTextParts(response).map(({ text }) => text).join('\n'))
      if (answer) return { response: answer, sources: [...sources], actions }
      break
    }

    input.push(...output)
    for (const call of calls) {
      if (!call.call_id) throw new Error('OpenAI returned a tool call without an ID')
      let result: unknown = { error: 'The requested tool is unavailable.' }
      const tool = tools.find(({ name }) => name === call.name)
      if (tool) {
        try {
          const values: unknown = JSON.parse(call.arguments ?? '{}')
          if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('Invalid tool input')
          result = await tool.run(values as Record<string, unknown>, signal)
        } catch {
          result = { error: 'The tool could not finish. Do not claim it succeeded.' }
        }
      }
      input.push({ type: 'function_call_output', call_id: call.call_id, output: JSON.stringify(result) })
    }
  }

  throw new Error('Carely agent returned no response')
}
