import { useEffect, useRef, useState } from 'react'
import { Download, ScanLine } from 'lucide-react'
import QRCode from 'qrcode'
import { Dialog } from '../Dialog'
import { Button } from '../UI'
import type { Employee } from '../../types/api'
import { workerIdFromQr, workerQrValue } from '../../lib/casualWorkers'
import { useToast } from '../Toast'

export function CasualWorkerCard({ worker, onClose }: { worker: Employee; onClose: () => void }) {
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const toast = useToast()
  useEffect(() => {
    let live = true
    void QRCode.toDataURL(workerQrValue(worker.id), { width: 320, margin: 2, errorCorrectionLevel: 'M' })
      .then(value => { if (live) setUrl(value) })
      .catch(() => { if (live) setError('QR code could not be generated.') })
    return () => { live = false }
  }, [worker.id])
  async function download() {
    try {
      const { jsPDF } = await import('jspdf')
      const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: [65, 90] })
      pdf.setFontSize(11)
      pdf.text('CK / AR • Worker card', 32.5, 10, { align: 'center' })
      pdf.setFontSize(12)
      pdf.text(worker.name, 32.5, 20, { align: 'center', maxWidth: 55 })
      pdf.setFontSize(10)
      pdf.text(worker.employee_no || worker.id.slice(0, 8), 32.5, 34, { align: 'center' })
      pdf.addImage(url, 'PNG', 12.5, 38, 40, 40)
      pdf.setFontSize(8)
      pdf.text('Scan at the staff attendance desk', 32.5, 84, { align: 'center' })
      pdf.save('worker-card-' + (worker.employee_no || worker.id.slice(0, 8)) + '.pdf')
    } catch (cause) { toast.error('Could not download card', cause instanceof Error ? cause.message : '') }
  }
  return <Dialog open title="Worker QR card" onClose={onClose} size="small">
    <div className="casual-qr-card">
      <strong>{worker.name}</strong>
      <span>{worker.employee_no || worker.id.slice(0, 8)}</span>
      {url && <img src={url} alt={'Scannable QR code for ' + worker.name} width={220} height={220} />}
      {error && <p role="alert">{error}</p>}
      <p className="table-subtext">Scan this card at the attendance desk. The code contains the worker ID only.</p>
      <Button icon={Download} disabled={!url} onClick={() => void download()}>Download printable card</Button>
    </div>
  </Dialog>
}

export function WorkerQrScanner({ onScan, onClose }: { onScan: (value: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const stop = useRef<(() => void) | null>(null)
  const active = useRef(true)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')
  const [manual, setManual] = useState('')
  useEffect(() => {
    active.current = true
    return () => { active.current = false; stop.current?.() }
  }, [])
  const accept = (value: string) => {
    if (!workerIdFromQr(value)) { setError('This is not a worker QR code.'); return }
    stop.current?.()
    active.current = false
    onScan(value)
  }
  const start = async () => {
    if (!video.current) return
    setError('')
    setRunning(true)
    try {
      const { BrowserQRCodeReader } = await import('@zxing/browser')
      if (!active.current || !video.current) return
      const reader = new BrowserQRCodeReader()
      const controls = await reader.decodeFromVideoDevice(undefined, video.current, (result, _error, scanner) => {
        if (result && active.current && workerIdFromQr(result.getText())) {
          scanner.stop()
          accept(result.getText())
        }
      })
      if (!active.current) controls.stop()
      else stop.current = () => controls.stop()
    } catch (cause) {
      if (active.current) { setRunning(false); setError(cause instanceof Error ? cause.message : 'Camera is unavailable.') }
    }
  }
  return <Dialog open title="Scan worker card" onClose={onClose}>
    <div className="form-stack">
      <video ref={video} className="casual-qr-video" autoPlay muted playsInline hidden={!running} />
      {!running && <Button icon={ScanLine} onClick={() => void start()}>Use camera</Button>}
      {error && <p role="alert">{error}</p>}
      <form className="form-stack" onSubmit={event => { event.preventDefault(); accept(manual) }}>
        <label className="field"><span className="field__label">USB scanner or QR text</span>
          <input className="input" autoFocus value={manual} onChange={event => setManual(event.target.value)} placeholder="Scan or paste the worker code" />
        </label>
        <Button type="submit" disabled={!manual.trim()}>Find worker</Button>
      </form>
    </div>
  </Dialog>
}
