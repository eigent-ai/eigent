# ========= Copyright 2025-2026 @ Eigent.ai All Rights Reserved. =========
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.
# ========= Copyright 2025-2026 @ Eigent.ai All Rights Reserved. =========

"""Tell work the user wants once from what they want remembered.

Every check only skips or shortens a match of the phrase patterns in
``maintainer``. The word lists cover clear cases and leave the rest saved.
"""

from __future__ import annotations

import re

# A message that states a rule is kept, also when it reads like a request.
_RULE_WORDS = re.compile(
    r"\b(?:always|never|every|each|by default|from now on|going forward|must"
    r"|should|don'?t|do not|avoid|prefer|conventions?|standards?|rules?"
    r"|guidelines?|reply in|respond in|answer in|before|after|whenever|when"
    r"|wherever|where possible|unless|instead of|rather than)\b"
    r"|总是|始终|每次|每个|默认|一律|以后|今后|从现在|必须|不要|别用|禁止|避免"
    r"|务必|统一|都用|都要|而不是|回复用|用中文|用英文|之前|前先|之后|每当|的时候"
    r"|不用|尽量|最好|优先|规范|约定|规则|要求|不能|只用|(?<![超同及实小临定])时(?!间)",
    re.I,
)
_FROM_NOW_ON = (
    r"\b(?:always|never|by default|from now on|going forward|whenever)\b"
    r"|总是|始终|默认|一律|以后|今后|从现在"
)
# The rule words that a request for one piece of work does not use.
_LASTING_WORDS = re.compile(
    _FROM_NOW_ON + r"|\b(?:every|each)\b|每次|每个|每当", re.I
)

_FILE_NAME = r"[`'\"]?[A-Za-z0-9_./-]*\.[A-Za-z][A-Za-z0-9]{0,5}\b"
_TARGET = (
    r"(?:(?:the|a|an|all|any|this|that|these|those|my|our|me|us|it|them"
    r"|some|out|why|what|how|where|which|whether|if)\b|\d|" + _FILE_NAME + ")"
)
_TARGET_ZH = r"\s*(?:一|个|份|下|几|两|这|那|" + _FILE_NAME + ")"
# Verbs that open a request for work rather than a convention. Verbs that
# also open conventions ("write docs in English", "run lint before ...") are
# left out. The rest open conventions too ("create branches from develop",
# "新建组件放在 src/components 下"), so they count only when a specific target
# follows them: "the", "me", a number, a file name, "一个", "一下".
_REQUEST_VERBS = (
    r"create|implement|fix|refactor|investigate|analy[sz]e|summari[sz]e"
    r"|rename|scrape|set up|tell|help|research|fetch|plot|delete|download"
    r"|find|remove|compare"
)
_REQUEST_ZH = (
    r"帮我|帮忙|请帮|麻烦|看看|看一下"
    r"|(?:创建|新建|实现|修复|重构|调研|起草|下载)" + _TARGET_ZH
)
_ENDS_AS_QUESTION = re.compile(r"[?？]\s*$")
_LEAD_LENGTH = 2000
_SENTENCE_BREAK = re.compile(r"[.!?;](?:\s|$)|[。！？；\n]")
_CLAUSE_BREAK = re.compile(r"[,.!?;](?:\s|$)|[，。！？；\n]")

# Requests beside a wish. The sentence they stand in is not the wish itself,
# so the verbs that also open conventions count here.
_TASK_VERBS = (
    _REQUEST_VERBS + r"|write|make|build|generate|add|draft|design|draw|run"
    r"|open|send|show|give|list|explain|translate|convert|update|check|review"
    r"|look|get|move|put|copy|extract|calculate|count|deploy|install|push"
    r"|merge|change|replace|edit|rewrite|proofread|read|describe|prepare|book"
    r"|schedule|reply|post|publish|upload|sort|take|turn|do|start"
)
_TASK_VERBS_ZH = (
    r"写|做|画|生成|整理|翻译|更新|打开|加|改|查|总结|分析|导出|运行"
)
_NEXT = r"(?:(?:ok|okay|so|and|then|next|also|first)[,\s]+)*"
_ADDRESSED = (
    r"(?:(?:can|could|would|will) you(?: please)?|please|let'?s|now"
    r"|i(?:'d| would) like you to|i (?:want|need) you to)[,\s]+"
)
_ADDRESSED_TASK = (
    rf"{_NEXT}(?:{_ADDRESSED})+(?:{_TASK_VERBS})\s+{_TARGET}"
    r"|(?:现在|然后|接着|所以|另外|顺便)?(?:请)?(?:你)?"
    r"(?:帮我|帮忙|麻烦)(?!(?:\S|生成|整理|翻译|总结)的)"
)
_LIST_MARKER = r"\s*(?:\d+[.)]|[-*•])\s*"
_CLEAR_TASK = re.compile(
    rf"{_ADDRESSED_TASK}|{_NEXT}(?:{_REQUEST_VERBS})\s+{_TARGET}"
    rf"|(?:请)?(?:{_REQUEST_ZH})",
    re.I,
)
_LIKELY_TASK = re.compile(
    rf"{_NEXT}(?:{_TASK_VERBS})\s+(?:{_TARGET}|(?:one|her|him|last|next)\b)"
    rf"|(?:现在|然后|接着|再)?(?:请)?(?:(?:{_TASK_VERBS_ZH}){_TARGET_ZH}"
    r"|把[^，。！？；\n]+一下)",
    re.I,
)
# "add a README", "run it again": one piece of work, also next to a scope phrase.
_ONE_PIECE_TASK = re.compile(
    rf"{_NEXT}(?:{_ADDRESSED})*(?:{_TASK_VERBS})\s+"
    r"(?:(?:a|an|another|it|me|us|them|two|three)\b|\d)"
    rf"|(?:请)?(?:{_TASK_VERBS_ZH})(?:一|个|份|下|几|两)",
    re.I,
)
# Reads like a rule because of "prefer".
_ASK_THE_USER = re.compile(
    r"ask me (?:whether|if|which|what)(?:\s+\w+){0,3}\s+I prefer\b", re.I
)
_TASK_CLAUSE = re.compile(rf"\s*[,，]\s*(?={_ADDRESSED_TASK})", re.I)
_BETWEEN_SENTENCES = re.compile(r"(?<=[.!?;])\s+|(?<=[。！？；])\s*|\n\s*")

# What may stand right before "remember" when it is said to Eigent. After
# anything else, somebody recalls something or a product stores it.
_SAID_TO_EIGENT = re.compile(
    r"(?:^|[^\w\s'’>]|\b(?:please|pls|plz|also|and|but|so|then|always|just"
    r"|now|do|ok|okay|hey|hi|hello|eigent|must|let'?s|on|future|next time"
    r"|reference|(?:you|we) should|(?:can|could|will|would) you"
    r"|(?:you|sure|need|have|try|eigent) to))\s*$",
    re.I,
)
# "remember that" is explicit, so only a sentence about recalling is left out.
_RECALLED = re.compile(
    r"(?:\b(?:i|he|she|it|they|users?|people|who|cannot|\w+n['’]?t"
    r"|(?:do|did|if|when) you)|>)\s*$",
    re.I,
)
_SAID_OF_A_PRODUCT_ZH = re.compile(
    r"(?:让(?!你)[^，。,\s]{1,12}|用户|系统|应用|页面|程序|一个"
    r"|(?<![帮替给])我|[没别还]|>\s*)$"
)
# "Remember it.", "Remember what we did?", "记住了吗"
_NOTHING_TO_REMEMBER = re.compile(
    r"(?:it|this|that)?\W*$|(?:what|which|who|when|where|how|why)\b.*[?？]|了",
    re.I,
)
_FACT = re.compile(r"\b(?:to|is|are|am|was|uses?|goes|lives?)\b|'m\b", re.I)
# "whether I prefer", "which colour I prefer", "a letter that says I prefer"
_ASKED_OR_QUOTED = re.compile(
    r"(?:\b(?:whether|if|why|do|did|would|says|saying|titled"
    r"|(?:which|what)(?:\s+\w+){0,3})\s*"
    r"|(?:问(?:问|下|一下)?|猜(?:猜)?|如果|假如|要是|假设|是否|是不是)\s*)$",
    re.I,
)
_QUESTION_ZH = re.compile(r"[^，。！；,\n]{0,12}(?:什么|哪|谁|怎么|吗|还是)")
# "I prefer the second option": an answer about what is on the table now.
_THING = r"(?:one|option|version|variant|choice|approach|design|draft|idea)"
_CHOICE = re.compile(
    r"(?:the\s+)?(?:first|second|third|fourth|last|latter|former|other)"
    rf"(?:\s+{_THING}\b|\s*(?:[,.!;]|$))"
    r"|the\s+\w+\s+(?:one|option|draft)\b"
    rf"|{_THING}\s+(?:[a-z]|\d+|one|two|three)\b|[a-d]\s*(?:[,.!;]|$)"
    r"|(?:this|these|those)\b(?!\s+(?:project|space|workspace)\b|.{0,30}:)"
    r"|that\b(?!\s+(?:you|we|i|all|every|the|it|they|no)\b)"
    r"|it\b(?!\s+(?:when|if|that|to)\b)"
    r"|[这那](?:个|种|样|版|张|份|套|一)(?!项目|空间|工作区|.{0,15}[：:])"
    r"|第[一二三四五\d]+(?:个|种|版|张|条|款|套)|前者|后者"
    r"|方案\s*[a-d一二三\d]|[a-d]\s*(?:方案|版|选项)|你?(?:刚才|刚刚|上面)",
    re.I,
)
# Words that tie a wish to the work at hand.
_THIS_TIME_ONLY = re.compile(
    r"\bthis time\b(?![\s-]*(?:zone|slot|frame|of))|\bjust (?:this )?once\b"
    r"|\bfor (?:now|the moment|the time being|today)\b"
    r"|\bin this (?:answer|reply|response)\b"
    r"|\bfor this (?:one|task|run|request|question|answer|reply|response"
    r"|message|report|document|doc|email|letter|post|article|page|slide|deck"
    r"|presentation|chart|script|pr|commit|change|demo|trip)\b"
    r"|这次(?!的)|这一次|本次|暂时"
    r"|这[个份篇封张条段](?:任务|报告|文档|邮件|文章|脚本|回答|演示|提交|图)",
    re.I,
)
# "Translate this: I prefer ...": the text to work on, not the user's wish.
_TEXT_TO_WORK_ON = re.compile(
    r"(?:\b(?:translate|proofread|rewrite|rephrase|paraphrase|polish|grammar"
    r"|wording|reply to|respond to)\b|翻译|润色|改写|校对|回复)"
    r"[^.。\n]{0,80}[:：]\s*$",
    re.I,
)
# Ends the request that the sentences before it belong to.
_STATES_A_RULE = re.compile(
    _FROM_NOW_ON + r"|\bremember that\b|\bI prefer\b"
    r"|\bmy (?:preference|default) is\b|记住|我更?(?:偏好|喜欢)",
    re.I,
)
# "Write the script and remember to handle empty lines."
_DETAIL = re.compile(r"to\b|[要得把先加]", re.I)


def _sentences(text: str) -> list[tuple[int, str]]:
    """The non-empty sentences and lines of ``text`` with their positions."""
    found: list[tuple[int, str]] = []
    start = 0
    for gap in [*_BETWEEN_SENTENCES.finditer(text), None]:
        sentence = text[start : gap.start() if gap else len(text)]
        # The marker of a numbered list belongs to its item.
        if gap and re.fullmatch(_LIST_MARKER, sentence):
            continue
        if sentence.strip():
            found.append((start, sentence))
        start = gap.end() if gap else start
    return found


def _is_quoted(lead: str) -> bool:
    """Whether ``lead`` ends inside quotation marks or a quoted line."""
    return bool(
        lead.count('"') % 2
        or any(
            lead.count(a) > lead.count(b) for a, b in ("“”", "「」", "《》")
        )
        or lead.rsplit("\n", 1)[-1].lstrip().startswith(">")
    )


def _is_task(sentence: str) -> bool:
    if _CLEAR_TASK.match(sentence):
        return not _LASTING_WORDS.search(sentence)
    return bool(_LIKELY_TASK.match(sentence)) and not _RULE_WORDS.search(
        sentence
    )


def reads_as_one_off(raw: str, content: str, lead: str) -> bool:
    """Whether a scoped message clearly asks for work rather than a rule.

    ``lead`` is the text before the scope phrase.
    """
    if _ASK_THE_USER.match(content):
        return True
    if _RULE_WORDS.search(content):
        return False
    if (
        _CLEAR_TASK.match(content)
        or (_CLEAR_TASK.match(raw) and not _SENTENCE_BREAK.search(lead))
        or _ENDS_AS_QUESTION.search(content)
    ):
        return True
    # These verbs open conventions as well, so the rest has to fit too.
    return not _RULE_WORDS.search(lead) and bool(
        _ONE_PIECE_TASK.match(content)
        or (_ONE_PIECE_TASK.match(raw) and not _CLAUSE_BREAK.search(lead))
    )


def is_said_in_passing(lead: str, phrase: str, content: str) -> bool:
    """Whether "remember", "I prefer" and the like only belong to a request.

    As in "ask me whether I prefer tea or coffee", "I prefer the second
    option" or "write the script and remember to handle empty lines".
    ``lead`` is the text before the phrase, ``content`` the text after it.
    """
    if _is_quoted(lead):
        return True
    lead = lead[-_LEAD_LENGTH:]
    if _TEXT_TO_WORK_ON.search(lead):
        return True
    # The part of the sentence that comes before the phrase.
    before = _BETWEEN_SENTENCES.split(lead)[-1]
    wish = _sentences(content)[0][1]
    phrase = phrase.casefold()
    this_time_only = bool(
        _THIS_TIME_ONLY.search(before) or _THIS_TIME_ONLY.search(wish)
    )
    if "remember" not in phrase and "记住" not in phrase:
        return (
            this_time_only
            or bool(_ASKED_OR_QUOTED.search(before) and wish[:3] != "is ")
            or bool(_QUESTION_ZH.match(wish))
            or (
                bool(_CHOICE.match(wish) or _CLEAR_TASK.match(wish))
                and not _LASTING_WORDS.search(wish)
            )
        )
    if "that" in phrase:
        return bool(_RECALLED.search(before))
    if (
        _SAID_OF_A_PRODUCT_ZH.search(before)
        if "记住" in phrase
        else not _SAID_TO_EIGENT.search(before)
    ):
        return True
    if re.search(r"[：:]", phrase):
        return False
    if this_time_only or _NOTHING_TO_REMEMBER.match(wish):
        return True
    if _ENDS_AS_QUESTION.search(wish) and not _FACT.search(wish):
        return True
    return bool(
        _DETAIL.match(wish)
        and not _RULE_WORDS.search(before + wish)
        and any(_is_task(sentence) for _, sentence in _sentences(lead))
    )


def without_requests(content: str) -> str:
    """Leave out the requests that follow a wish in the same message.

    "tabs. Create hello.py and run it." keeps "tabs.". What follows a request
    belongs to it, up to the next sentence that states something lasting.
    """
    kept = ""
    kept_to = 0
    in_request = False
    for start, sentence in _sentences(content):
        if start:
            if _STATES_A_RULE.search(sentence):
                in_request = False
            elif _is_task(sentence):
                in_request = True
            if in_request or _ENDS_AS_QUESTION.search(sentence):
                continue
        clause = _TASK_CLAUSE.search(sentence)
        if clause and not _RULE_WORDS.search(sentence):
            sentence = sentence[: clause.start()]
            in_request = True
        gap = content[kept_to:start]
        kept += (" " if gap.strip() else gap) + sentence
        kept_to = start + len(sentence)
    return kept.strip()
