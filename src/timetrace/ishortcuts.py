"""The three iPhone shortcuts behind phonelog.py, generated as signed .shortcut files.

Import them on the Mac and iCloud syncs them to the iPhone. Automations don't sync and need a place
picked on the phone, so the user still adds three automations there that run these shortcuts:

    Leave › Home        → "Timetrace · Left home"     appends  leave <ISO 8601 time>  to timetrace/places.txt
    Arrive › Home       → "Timetrace · Got home"      appends  arrive <ISO 8601 time> to timetrace/places.txt
    Time of Day (daily) → "Timetrace · Export steps"  appends  <hour start> <steps>    per hour of the last 3 days
                                                       to timetrace/steps.txt

Paths are relative to iCloud Drive › Shortcuts, which is what Append to Text File uses when no folder is
picked. Action and parameter names follow OS 27 Shortcuts (ToolKit metadata and exported samples).
"""
import plistlib
import subprocess
import tempfile
import uuid
from pathlib import Path

from . import paths, phonelog

OBJ = "￼"  # the placeholder character a variable occupies inside a text field
NAMES = {
    "leave": {"zh": "Timetrace · 离开家", "en": "Timetrace · Left home"},
    "arrive": {"zh": "Timetrace · 到家", "en": "Timetrace · Got home"},
    "steps": {"zh": "Timetrace · 导出步数", "en": "Timetrace · Export steps"},
}
ICONS = {"leave": (61444, 431817727), "arrive": (61444, 4292093695), "steps": (61440, 463140863)}  # map / default glyph
STEPS_DAYS = 3


def _uid():
    return str(uuid.uuid4()).upper()


def _out(action_uuid, name):
    return {"Type": "ActionOutput", "OutputUUID": action_uuid, "OutputName": name}


def _attachment(value):
    return {"Value": value, "WFSerializationType": "WFTextTokenAttachment"}


def _text(*parts):
    """A text field mixing literal strings and variables (dicts)."""
    s, attachments = "", {}
    for p in parts:
        if isinstance(p, str):
            s += p
        else:
            attachments[f"{{{len(s.encode('utf-16-le')) // 2}, 1}}"] = p
            s += OBJ
    return {"Value": {"string": s, "attachmentsByRange": attachments}, "WFSerializationType": "WFTextTokenString"}


def _action(ident, **params):
    return {"WFWorkflowActionIdentifier": ident, "WFWorkflowActionParameters": params}


def _format_iso(date_value):
    u = _uid()
    return u, _action("is.workflow.actions.format.date", UUID=u, WFDate=_text(date_value),  # a token string, not an attachment
                      WFDateFormatStyle="ISO 8601", WFISO8601IncludeTime=True)


def _append(path, text):
    return _action("is.workflow.actions.file.append", UUID=_uid(), WFFilePath=path, WFInput=text,
                   WFAppendFileWriteMode="Append", WFAppendOnNewLine=True)


def _place(word):
    """Format now as ISO 8601 and append '<word> <time>' to timetrace/places.txt."""
    fmt, action = _format_iso({"Type": "CurrentDate"})
    return [action, _append(f"timetrace/{phonelog.FILES['places']}", _text(f"{word} ", _out(fmt, "Formatted Date")))]


def _steps():
    find, group, end, start_d, fmt, value, line, combined = (_uid() for _ in range(8))
    item = _attachment({"Type": "Variable", "VariableName": "Repeat Item"})
    filt = {"Value": {"WFActionParameterFilterPrefix": 1, "WFContentPredicateBoundedDate": False, "WFActionParameterFilterTemplates": [
        {"Property": "Type", "Operator": 4, "Removable": False, "Bounded": True,
         "Values": {"Enumeration": {"Value": "Steps", "WFSerializationType": "WFStringSubstitutableState"}}},
        {"Property": "Start Date", "Operator": 1001, "Removable": True, "Bounded": True,  # is in the last N days
         "Values": {"Number": str(STEPS_DAYS), "Unit": 16}}]},
        "WFSerializationType": "WFContentPredicateTableTemplate"}
    return [
        _action("is.workflow.actions.filter.health.quantity", UUID=find, WFContentItemFilter=filt,
                WFHKSampleFilteringGroupBy="Hour", WFHKSampleFilteringFillMissing=False),
        _action("is.workflow.actions.repeat.each", UUID=_uid(), GroupingIdentifier=group, WFControlFlowMode=0,
                WFInput=_attachment(_out(find, "Health Samples"))),
        _action("is.workflow.actions.properties.health.quantity", UUID=start_d, WFContentItemPropertyName="Start Date", WFInput=item),
        _action("is.workflow.actions.format.date", UUID=fmt, WFDate=_text(_out(start_d, "Start Date")),
                WFDateFormatStyle="ISO 8601", WFISO8601IncludeTime=True),
        _action("is.workflow.actions.properties.health.quantity", UUID=value, WFContentItemPropertyName="Value", WFInput=item),
        _action("is.workflow.actions.gettext", UUID=line, WFTextActionText=_text(_out(fmt, "Formatted Date"), " ", _out(value, "Value"))),
        _action("is.workflow.actions.repeat.each", UUID=end, GroupingIdentifier=group, WFControlFlowMode=2),
        _action("is.workflow.actions.text.combine", UUID=combined, text=_attachment(_out(end, "Repeat Results")), WFTextSeparator="New Lines"),
        _append(f"timetrace/{phonelog.FILES['steps']}", _text(_out(combined, "Combined Text"))),
    ]


def build(kind, lang="zh"):
    """The shortcut as a plist dict."""
    actions = {"leave": lambda: _place("leave"), "arrive": lambda: _place("arrive"), "steps": _steps}[kind]()
    glyph, color = ICONS[kind]
    return {
        "WFWorkflowName": NAMES[kind].get(lang, NAMES[kind]["en"]),
        "WFWorkflowActions": actions,
        "WFWorkflowClientVersion": "4018.0.4", "WFWorkflowMinimumClientVersion": 900, "WFWorkflowMinimumClientVersionString": "900",
        "WFWorkflowIcon": {"WFWorkflowIconGlyphNumber": glyph, "WFWorkflowIconStartColor": color},
        "WFWorkflowImportQuestions": [], "WFWorkflowInputContentItemClasses": [], "WFWorkflowOutputContentItemClasses": [],
        "WFWorkflowTypes": [], "WFWorkflowHasOutputFallback": False, "WFWorkflowHasShortcutInputVariables": False,
    }


def make(lang="zh", out_dir=None, sign=True):
    """Write the three shortcuts (signed, so Shortcuts will import them) and return their paths."""
    out_dir = Path(out_dir or paths.SUPPORT / "shortcuts")
    out_dir.mkdir(parents=True, exist_ok=True)
    made = []
    with tempfile.TemporaryDirectory() as tmp:
        for kind in NAMES:
            name = build(kind, lang)["WFWorkflowName"]
            raw = Path(tmp) / f"{kind}.shortcut"
            raw.write_bytes(plistlib.dumps(build(kind, lang), fmt=plistlib.FMT_BINARY))
            dst = out_dir / f"{name}.shortcut"
            if sign:
                r = subprocess.run(["shortcuts", "sign", "--mode", "people-who-know-me", "--input", str(raw), "--output", str(dst)],
                                   capture_output=True, text=True, timeout=120)
                if r.returncode != 0 or not dst.exists():
                    raise RuntimeError(f"shortcuts sign failed for {name}: {(r.stderr or r.stdout).strip()}")
            else:
                dst.write_bytes(raw.read_bytes())
            made.append(dst)
    return made


def install(lang="zh"):
    """Create the iCloud folder, write the signed shortcuts and open each one in Shortcuts (it asks to add it)."""
    phonelog.init()
    files = make(lang)
    for f in files:
        subprocess.run(["open", str(f)], check=False)
    return files
