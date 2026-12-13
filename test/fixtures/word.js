import JSZip from 'jszip';
export const makeWord=async(reference='',headers=['Horas','LUN','MAR','MIE','JUE','VIE'])=>{
 const cell=(text,props='')=>`<w:tc><w:tcPr>${props}</w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
 const merge='<w:vMerge w:val="restart"/>',cont='<w:vMerge/>';
 const painted=merge+'<w:tcBorders><w:bottom w:val="double" w:sz="8" w:color="5E3214"/></w:tcBorders><w:shd w:val="clear" w:fill="7030A0"/>';
 const row=values=>'<w:tr>'+values.join('')+'</w:tr>';
 const table='<w:tbl>'+row(headers.map(t=>cell(t)))
  +row([cell('07:00 a 08:00'),cell('TST1 Curso fijo',painted),cell('TST2 Curso pendiente',merge),cell('TST4 Otro curso pendiente',merge),cell('TUTORÍA',merge),cell('')])
  +row([cell('08:00 a 09:00'),cell('',cont),cell('',cont),cell('',cont),cell('',cont),cell('')])
  +row([cell('09:00 a 10:00'),cell('Dr. Fijo Prueba'),cell(''),cell(''),cell(''),cell('')])+'</w:tbl>';
 // El docente se escribe dentro de la celda principal para vincularlo a todos sus bloques.
 const content=table.replace('TST1 Curso fijo','TST1 Curso fijo</w:t></w:r></w:p><w:p><w:r><w:t>Dr. Fijo Prueba');
 const zip=new JSZip();zip.file('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Aula: TEST-301</w:t></w:r></w:p><w:p><w:r><w:t>CICLO: I</w:t></w:r></w:p>'+content+(reference?'<w:p><w:r><w:t>Referencia de prueba: '+reference+'</w:t></w:r></w:p>':'')+'</w:body></w:document>');
 return zip.generateAsync({type:'nodebuffer'});
};

