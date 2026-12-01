"""Generate the approved hospital form and submit mail over verified TLS."""
import base64
import io
import json
import pathlib
import smtplib
import ssl
import sys
import zipfile
from email.message import EmailMessage
from xml.etree import ElementTree as ET

NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
ET.register_namespace("", NS)


def attachment(fields):
    output = io.BytesIO()
    template = pathlib.Path(__file__).with_name("shaoyifu-checkup.xlsx")
    with zipfile.ZipFile(template) as source, zipfile.ZipFile(output, "w") as dest:
        for part in source.infolist():
            data = source.read(part)
            if part.filename == "xl/worksheets/sheet1.xml":
                sheet = ET.fromstring(data)
                for address, key in {"B3": "name", "D3": "packageName", "E3": "addons",
                                     "H3": "idNumber", "I3": "phone"}.items():
                    cell = sheet.find(f".//{{{NS}}}c[@r='{address}']")
                    for child in list(cell):
                        cell.remove(child)
                    cell.set("t", "inlineStr")
                    ET.SubElement(ET.SubElement(cell, f"{{{NS}}}is"), f"{{{NS}}}t").text = fields[key]
                data = ET.tostring(sheet, encoding="utf-8", xml_declaration=True)
            dest.writestr(part, data)
    return output.getvalue()


def main():
    args = json.loads(sys.stdin.buffer.read())
    if args["action"] == "render":
        print(base64.b64encode(attachment(args["fields"])).decode("ascii"))
        return
    message = EmailMessage()
    message["From"] = args["email"]
    message["To"] = args["to"]
    message["Subject"] = "嘉医汇体检预约名单" if args.get("file") else "嘉医汇发件邮箱绑定测试"
    message.set_content("体检预约名单见附件，请回复本邮箱确认。" if args.get("file") else "健康规划师本人邮箱发信测试。")
    if args.get("file"):
        message.add_attachment(base64.b64decode(args["file"]), maintype="application",
                               subtype="vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                               filename="邵医体检（嘉医汇）.xlsx")
    try:
        smtp = smtplib.SMTP_SSL("smtp.exmail.qq.com", 465, timeout=15, context=ssl.create_default_context())
        smtp.login(args["email"], args["code"])
    except (OSError, smtplib.SMTPException):
        sys.exit(3)  # Message submission has not started.
    try:
        smtp.send_message(message)
    except (smtplib.SMTPRecipientsRefused, smtplib.SMTPSenderRefused, smtplib.SMTPDataError):
        sys.exit(3)  # Explicit negative acknowledgement.
    finally:
        smtp.close()


if __name__ == "__main__":
    main()
